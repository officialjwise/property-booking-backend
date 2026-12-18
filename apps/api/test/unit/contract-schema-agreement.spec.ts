import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as ts from 'typescript';

/**
 * The published contract comes in two forms: the TypeScript types in
 * `@officialjwise/property-booking-contracts`, and `docs/api/openapi.json`,
 * from which a client may generate its own. They must say the same thing.
 * A field the types call `string | null` and the schema calls `string`
 * gives a generated client a type that is wrong at runtime, the first time
 * the API sends a null.
 *
 * Each schema is walked beside the type a client is given for it: the
 * contract interface its DTO class implements, or for a nested object, the
 * type of the parent contract property, down through arrays and unions.
 * A DTO class may declare a narrower type than the interface it implements,
 * so the class alone is never the measure.
 */

const API_ROOT = resolve(__dirname, '../..');
const ROOT = resolve(API_ROOT, '../..');

type Schema = Record<string, any>;
interface OpenApiDocument {
  components: { schemas: Record<string, Schema> };
}

interface Finding {
  readonly kind:
    | 'null-not-in-schema'
    | 'schema-null-only'
    | 'optional-but-required'
    | 'required-but-optional'
    | 'schema-only'
    | 'unmatched-variant';
  readonly where: string;
}

function program(): { checker: ts.TypeChecker; classes: Map<string, ts.ClassDeclaration> } {
  const configPath = ts.findConfigFile(
    API_ROOT,
    (path) => ts.sys.fileExists(path),
    'tsconfig.json',
  );
  if (!configPath) throw new Error('apps/api/tsconfig.json not found');
  const config = ts.readConfigFile(configPath, (path) => ts.sys.readFile(path));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, API_ROOT);
  const files = parsed.fileNames.filter(
    (file) => file.includes('/src/') && !file.endsWith('.spec.ts'),
  );
  const built = ts.createProgram(files, parsed.options);
  const classes = new Map<string, ts.ClassDeclaration>();
  const wanted = new Set(files);
  for (const source of built.getSourceFiles()) {
    if (!wanted.has(source.fileName)) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isClassDeclaration(node) && node.name) classes.set(node.name.text, node);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { checker: built.getTypeChecker(), classes };
}

function audit(
  checker: ts.TypeChecker,
  classes: Map<string, ts.ClassDeclaration>,
  document: OpenApiDocument,
): Finding[] {
  const schemas = document.components.schemas;
  const constituents = (type: ts.Type): readonly ts.Type[] =>
    type.isUnion() ? type.types : [type];
  const isNull = (type: ts.Type): boolean => (type.flags & ts.TypeFlags.Null) !== 0;
  const isAbsent = (type: ts.Type): boolean =>
    (type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0;
  const present = (type: ts.Type): ts.Type[] =>
    constituents(type).filter((part) => !isNull(part) && !isAbsent(part));
  const elements = (type: ts.Type): ts.Type[] =>
    checker.isArrayType(type) || checker.isTupleType(type)
      ? [...checker.getTypeArguments(type as ts.TypeReference)]
      : [type];
  const refOf = (schema: Schema | undefined): string | undefined =>
    (schema?.$ref as string | undefined) ??
    ((schema?.allOf as Schema[] | undefined)?.find((part) => part.$ref)?.$ref as
      string | undefined);
  const nameOf = (ref: string): string => ref.split('/').pop() ?? ref;

  /** The interfaces a class implements, or the class itself when it implements none. */
  const clientTypes = (name: string): ts.Type[] => {
    const declaration = classes.get(name);
    if (!declaration) return [];
    const implemented = (declaration.heritageClauses ?? [])
      .filter((clause) => clause.token === ts.SyntaxKind.ImplementsKeyword)
      .flatMap((clause) => clause.types.map((type) => checker.getTypeAtLocation(type)));
    return implemented.length > 0 ? implemented : [checker.getTypeAtLocation(declaration)];
  };

  const findings: Finding[] = [];
  const seen = new Set<string>();
  const walk = (name: string, types: readonly ts.Type[], via: string): void => {
    const schema = schemas[name];
    if (!schema || types.length === 0) return;
    const key = `${name}|${types.map((type) => checker.typeToString(type)).join('|')}`;
    if (seen.has(key)) return;
    seen.add(key);
    const required = new Set<string>((schema.required as string[] | undefined) ?? []);
    for (const [property, definition] of Object.entries(
      (schema.properties ?? {}) as Record<string, Schema>,
    )) {
      const where = `${name}.${property} (via ${via})`;
      const symbols = types
        .map((type) => type.getProperty(property))
        .filter((symbol): symbol is ts.Symbol => symbol !== undefined);
      if (symbols.length === 0) {
        findings.push({ kind: 'schema-only', where });
        continue;
      }
      const propertyTypes = symbols.map((symbol) => checker.getTypeOfSymbol(symbol));
      const typeAdmitsNull = propertyTypes.some((type) => constituents(type).some(isNull));
      const typeOptional = symbols.some((symbol) => (symbol.flags & ts.SymbolFlags.Optional) !== 0);
      const schemaAdmitsNull = definition.nullable === true;
      if (typeAdmitsNull && !schemaAdmitsNull) findings.push({ kind: 'null-not-in-schema', where });
      if (!typeAdmitsNull && schemaAdmitsNull) findings.push({ kind: 'schema-null-only', where });
      if (typeOptional && required.has(property))
        findings.push({ kind: 'optional-but-required', where });
      if (!typeOptional && !required.has(property))
        findings.push({ kind: 'required-but-optional', where });

      const inner = propertyTypes.flatMap(present).flatMap(elements).flatMap(present);
      const ref = refOf(definition) ?? refOf(definition.items as Schema | undefined);
      if (ref) walk(nameOf(ref), inner, `${via} > ${property}`);
      const union = (definition.oneOf ??
        (definition.items as Schema | undefined)?.oneOf ??
        []) as Schema[];
      for (const variant of union) {
        const variantRef = refOf(variant);
        if (!variantRef) continue;
        const variantSchema = schemas[nameOf(variantRef)];
        // A variant is the union member whose tag takes one of the variant's values.
        const tag = Object.entries(
          (variantSchema?.properties ?? {}) as Record<string, Schema>,
        ).find(([, tagged]) => Array.isArray(tagged.enum));
        const values = (tag?.[1].enum as string[] | undefined) ?? [];
        const members = inner.flatMap(constituents).filter((member) => {
          const tagSymbol = tag ? member.getProperty(tag[0]) : undefined;
          return (
            tagSymbol !== undefined &&
            constituents(checker.getTypeOfSymbol(tagSymbol)).some(
              (literal) => literal.isStringLiteral() && values.includes(literal.value),
            )
          );
        });
        if (members.length === 0) {
          findings.push({ kind: 'unmatched-variant', where: `${where} -> ${nameOf(variantRef)}` });
        } else {
          walk(nameOf(variantRef), members, `${via} > ${property}[${values.join('|')}]`);
        }
      }
    }
  };
  for (const name of Object.keys(schemas)) walk(name, clientTypes(name), name);
  return findings;
}

/**
 * Every `oneOf` of object schemas in the document, with where it is. A union
 * of scalars, such as the values of a free-form map, has nothing to tell apart.
 */
function unions(node: unknown, path: string, found: { path: string; schema: Schema }[] = []) {
  if (Array.isArray(node)) {
    node.forEach((item, index) => unions(item, `${path}[${index}]`, found));
  } else if (node !== null && typeof node === 'object') {
    const schema = node as Schema;
    if (Array.isArray(schema.oneOf) && (schema.oneOf as Schema[]).every((member) => member.$ref)) {
      found.push({ path, schema });
    }
    for (const [key, value] of Object.entries(schema)) unions(value, `${path}.${key}`, found);
  }
  return found;
}

const where = (findings: readonly Finding[], kind: Finding['kind']): string[] =>
  findings
    .filter((finding) => finding.kind === kind)
    .map((finding) => finding.where.split(' ')[0]!);

describe('the TypeScript contract and openapi.json say the same thing', () => {
  const document = JSON.parse(
    readFileSync(resolve(ROOT, 'docs/api/openapi.json'), 'utf8'),
  ) as OpenApiDocument;
  let checker: ts.TypeChecker;
  let classes: Map<string, ts.ClassDeclaration>;
  let findings: Finding[];

  beforeAll(() => {
    ({ checker, classes } = program());
    findings = audit(checker, classes, document);
  }, 120_000);

  it('marks nullable every field whose contract type admits null, and no other', () => {
    expect(where(findings, 'null-not-in-schema')).toEqual([]);
    expect(where(findings, 'schema-null-only')).toEqual([]);
  });

  it('requires no field the contract calls optional', () => {
    expect(where(findings, 'optional-but-required')).toEqual([]);
  });

  it('leaves optional only the request fields whose omission the server reads as null', () => {
    // Each is `T | null` in its contract interface and `@IsOptional()` on the
    // server, which accepts it left out. The interface asks a client for an
    // explicit null; the schema says what the server accepts. A response
    // field never belongs here: its key is always present.
    expect(where(findings, 'required-but-optional').sort()).toEqual([
      'CreateRatePlanRequestDto.activeUntil',
      'CreateTaxRuleRequestDto.activeUntil',
      'RateChargeDto.amountMinor',
      'RateChargeDto.basisPoints',
      'RateOverrideDto.weekdays',
      'UpdateAvailabilityRequestDto.maxStay',
      'UpdateAvailabilityRequestDto.minStay',
    ]);
  });

  it('documents no field the client type lacks, and matches every union member to its schema', () => {
    expect(where(findings, 'schema-only')).toEqual([]);
    expect(where(findings, 'unmatched-variant')).toEqual([]);
  });

  it('serves the fields dated search added as required, and nullable only where they may be null', () => {
    const shape = (schema: string, field: string) => {
      const definition = document.components.schemas[schema]!;
      return {
        required: ((definition.required as string[]) ?? []).includes(field),
        nullable: definition.properties[field].nullable === true,
      };
    };
    const always = { required: true, nullable: false };
    const orNull = { required: true, nullable: true };
    expect(shape('ListingSearchResultDto', 'stayTotal')).toEqual(orNull);
    expect(shape('ListingSearchResultDto', 'unitsLeft')).toEqual(orNull);
    expect(shape('ListingSearchResultDto', 'coverPhotoUrl')).toEqual(orNull);
    expect(shape('PublicAvailabilityDayDto', 'unitsLeft')).toEqual(orNull);
    expect(shape('BookingViewDto', 'guestName')).toEqual(orNull);
    // An organization's name is NOT NULL, and a booking cannot outlive its organization.
    expect(shape('BookingViewDto', 'organizationName')).toEqual(always);
    expect(shape('ReservationListItemDto', 'guestName')).toEqual(orNull);
  });

  it('names the schema for every value of every discriminated union', () => {
    const found = unions(document, '$');
    expect(found.length).toBeGreaterThan(0);
    for (const { path, schema } of found) {
      const discriminator = schema.discriminator as Schema | undefined;
      expect({ path, discriminator: discriminator?.propertyName }).toEqual({
        path,
        discriminator: expect.any(String),
      });
      const mapping = (discriminator?.mapping ?? {}) as Record<string, string>;
      for (const variant of schema.oneOf as Schema[]) {
        const ref = variant.$ref as string;
        const target = document.components.schemas[ref.split('/').pop()!]!;
        const values = (target.properties[discriminator!.propertyName].enum as string[]) ?? [];
        expect(values.length).toBeGreaterThan(0);
        for (const value of values)
          expect({ path, value, ref: mapping[value] }).toEqual({ path, value, ref });
      }
    }
  });

  it('catches a nullable left out of the schema, and a union with no mapping', () => {
    const broken = JSON.parse(JSON.stringify(document)) as OpenApiDocument;
    delete broken.components.schemas.BookingViewDto!.properties.guestName.nullable;
    expect(where(audit(checker, classes, broken), 'null-not-in-schema')).toEqual([
      'BookingViewDto.guestName',
    ]);

    const unmapped = JSON.parse(JSON.stringify(document)) as OpenApiDocument;
    delete unmapped.components.schemas.ListingSearchResultDto!.properties.location.discriminator
      .mapping;
    const failures = unions(unmapped, '$').filter(({ schema }) => !schema.discriminator?.mapping);
    expect(failures.map(({ path }) => path)).toEqual([
      '$.components.schemas.ListingSearchResultDto.properties.location',
    ]);
  });
});
