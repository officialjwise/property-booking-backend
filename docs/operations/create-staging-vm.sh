#!/usr/bin/env bash
#
# Creates the dev and staging host on Google Cloud: one VM running the API,
# Postgres and Redis as containers, with the database on a disk of its own.
#
# Read docs/operations/deployment.md first. It explains why this is one VM and
# not Cloud Run, and what the machine is expected to hold.
#
# This script creates infrastructure and nothing else. It installs no software,
# writes no .env and holds no secret. Every step is safe to run again: anything
# that already exists is left alone.
#
#   ./docs/operations/create-staging-vm.sh
#
# Override any of the settings below from the environment, for example:
#
#   ZONE=europe-west1-c MACHINE=e2-standard-2 ./docs/operations/create-staging-vm.sh
#
set -euo pipefail

PROJECT="${PROJECT:-pmtp-staging}"
REGION="${REGION:-europe-west1}"
ZONE="${ZONE:-europe-west1-b}"

VM="${VM:-pmtp-staging}"
MACHINE="${MACHINE:-e2-medium}"
BOOT_DISK_GB="${BOOT_DISK_GB:-30}"

DATA_DISK="${DATA_DISK:-${VM}-data}"
DATA_DISK_GB="${DATA_DISK_GB:-30}"

ADDRESS="${ADDRESS:-${VM}-ip}"
TAG="${TAG:-pmtp-api}"
BUCKET="${BUCKET:-${PROJECT}-backups}"
BACKUP_KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"

# Google's IAP tunnel comes from this range. SSH is reachable from here and
# nowhere else, so port 22 is never open to the internet.
IAP_RANGE="35.235.240.0/20"

say() { printf '\n== %s\n' "$1"; }
have() { gcloud "$@" >/dev/null 2>&1; }

say "Checking the active configuration"
# `gcloud config list --project` is not a valid invocation, and with set -e its
# hidden error ended the script here before it created anything.
gcloud config list 2>&1
echo "Account: $(gcloud config get-value account 2>/dev/null)"
echo "Project: ${PROJECT}   Zone: ${ZONE}"
echo
read -r -p "Create resources in this project? [y/N] " reply
[ "${reply}" = "y" ] || { echo "Stopped."; exit 1; }

say "Reserving a static external address"
if have compute addresses describe "${ADDRESS}" --region "${REGION}" --project "${PROJECT}"; then
  echo "${ADDRESS} already exists."
else
  gcloud compute addresses create "${ADDRESS}" \
    --region "${REGION}" --project "${PROJECT}"
fi
IP="$(gcloud compute addresses describe "${ADDRESS}" \
  --region "${REGION}" --project "${PROJECT}" --format='value(address)')"
echo "Address: ${IP}"

say "Creating the database disk"
if have compute disks describe "${DATA_DISK}" --zone "${ZONE}" --project "${PROJECT}"; then
  echo "${DATA_DISK} already exists."
else
  gcloud compute disks create "${DATA_DISK}" \
    --size "${DATA_DISK_GB}GB" --type pd-balanced \
    --zone "${ZONE}" --project "${PROJECT}"
fi

say "Creating the VM"
if have compute instances describe "${VM}" --zone "${ZONE}" --project "${PROJECT}"; then
  echo "${VM} already exists."
else
  # Confirm the image family before trusting it:
  #   gcloud compute images list --filter="family~ubuntu-2404" --uri
  gcloud compute instances create "${VM}" \
    --project "${PROJECT}" --zone "${ZONE}" \
    --machine-type "${MACHINE}" \
    --image-family ubuntu-2404-lts-amd64 --image-project ubuntu-os-cloud \
    --boot-disk-size "${BOOT_DISK_GB}GB" --boot-disk-type pd-balanced \
    --disk "name=${DATA_DISK},device-name=pmtpdata,mode=rw,auto-delete=no" \
    --address "${IP}" \
    --tags "${TAG}" \
    --metadata enable-oslogin=TRUE \
    --scopes https://www.googleapis.com/auth/devstorage.read_write
fi

say "Firewall: HTTP and HTTPS to the API only"
if have compute firewall-rules describe "${TAG}-web" --project "${PROJECT}"; then
  echo "${TAG}-web already exists."
else
  gcloud compute firewall-rules create "${TAG}-web" \
    --project "${PROJECT}" --direction INGRESS --priority 1000 \
    --network default --action ALLOW --rules tcp:80,tcp:443 \
    --source-ranges 0.0.0.0/0 --target-tags "${TAG}"
fi

say "Firewall: SSH through the IAP tunnel only"
if have compute firewall-rules describe "${TAG}-iap-ssh" --project "${PROJECT}"; then
  echo "${TAG}-iap-ssh already exists."
else
  gcloud compute firewall-rules create "${TAG}-iap-ssh" \
    --project "${PROJECT}" --direction INGRESS --priority 1000 \
    --network default --action ALLOW --rules tcp:22 \
    --source-ranges "${IAP_RANGE}" --target-tags "${TAG}"
fi

say "Firewall: closing the default network's public SSH and RDP"
# A project's default network is created with default-allow-ssh and
# default-allow-rdp open to 0.0.0.0/0 on every instance. While either is
# enabled, port 22 is open to the internet whatever the rule above says.
# Disabled rather than deleted, so the change is visible and reversible.
for RULE in default-allow-ssh default-allow-rdp; do
  if have compute firewall-rules describe "${RULE}" --project "${PROJECT}"; then
    gcloud compute firewall-rules update "${RULE}" --disabled --project "${PROJECT}"
  else
    echo "${RULE} does not exist."
  fi
done

say "Backup bucket"
if have storage buckets describe "gs://${BUCKET}" --project "${PROJECT}"; then
  echo "gs://${BUCKET} already exists."
else
  gcloud storage buckets create "gs://${BUCKET}" \
    --project "${PROJECT}" --location "${REGION}" \
    --uniform-bucket-level-access
fi

say "Deleting backups after ${BACKUP_KEEP_DAYS} days"
LIFECYCLE="$(mktemp)"
trap 'rm -f "${LIFECYCLE}"' EXIT
cat > "${LIFECYCLE}" <<JSON
{"rule":[{"action":{"type":"Delete"},"condition":{"age":${BACKUP_KEEP_DAYS}}}]}
JSON
gcloud storage buckets update "gs://${BUCKET}" --lifecycle-file="${LIFECYCLE}"

cat <<DONE

Done.

  VM        ${VM} (${MACHINE}) in ${ZONE}
  Address   ${IP}
  Database  ${DATA_DISK}, ${DATA_DISK_GB}GB, attached as /dev/disk/by-id/google-pmtpdata
  Bucket    gs://${BUCKET}, deleting objects after ${BACKUP_KEEP_DAYS} days

Connect with the tunnel, never a public port 22:

  gcloud compute ssh ${VM} --zone ${ZONE} --project ${PROJECT} --tunnel-through-iap

Next, on the VM: format and mount the database disk, install Docker, and build
the image there rather than on a Mac, because the image targets linux/amd64 and
argon2 ships prebuilt glibc bindings. docs/operations/deployment.md has the rest.

Nothing here writes a .env. Secrets are generated on the VM, owned by the deploy
user, mode 600.
DONE
