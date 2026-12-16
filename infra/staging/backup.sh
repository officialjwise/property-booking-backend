#!/usr/bin/env bash
#
# Nightly backup of the staging database to Cloud Storage. Runs on the staging
# VM from the deploy user's crontab:
#
#   15 2 * * * /srv/pmtp/backup.sh >> /srv/pmtp/backup.log 2>&1
#
# A custom-format pg_dump, checked before it is uploaded: a dump that is empty,
# or that pg_restore cannot list, fails the run and is never uploaded, so a
# broken dump does not quietly replace good ones. The bucket deletes objects
# after 14 days (its lifecycle rule, set by create-staging-vm.sh). Local copies
# are kept for three days on the database disk.
#
# Uploads use the VM's own service account through the metadata server. No key
# file, no secret.
#
# This backs up the database only. Uploaded files under
# /mnt/disks/pmtpdata/storage are not copied.
set -euo pipefail

# Cron's PATH is /usr/bin:/bin, and Google's Ubuntu images install gcloud as a
# snap, in /snap/bin.
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin"
# Run from a directory every user can read: started by hand through sudo, the
# caller's home is unreadable to deploy, and find then fails the run.
cd /

CONTAINER="${CONTAINER:-pmtp-staging-postgres-1}"
BUCKET="${BUCKET:-gs://pmtp-staging-backups}"
LOCAL="${LOCAL:-/mnt/disks/pmtpdata/backups}"
KEEP_LOCAL_DAYS="${KEEP_LOCAL_DAYS:-3}"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
FILE="${LOCAL}/pmtp-${STAMP}.dump"

mkdir -p "${LOCAL}"
echo "$(date -u +%FT%TZ) backup start ${FILE}"

docker exec "${CONTAINER}" pg_dump -U pmtp -d pmtp --format=custom > "${FILE}.partial"

if [ ! -s "${FILE}.partial" ]; then
  echo "dump is empty; not uploaded" >&2
  exit 1
fi
ENTRIES="$(docker exec -i "${CONTAINER}" pg_restore --list < "${FILE}.partial" | grep -c ' TABLE DATA ' || true)"
if [ "${ENTRIES}" -lt 1 ]; then
  echo "dump lists no table data; not uploaded" >&2
  exit 1
fi
mv "${FILE}.partial" "${FILE}"

gcloud storage cp --quiet "${FILE}" "${BUCKET}/postgres/$(basename "${FILE}")"
echo "$(date -u +%FT%TZ) uploaded $(basename "${FILE}"): $(stat -c %s "${FILE}") bytes, ${ENTRIES} tables with data"

find "${LOCAL}" -name 'pmtp-*.dump' -mtime "+${KEEP_LOCAL_DAYS}" -delete
