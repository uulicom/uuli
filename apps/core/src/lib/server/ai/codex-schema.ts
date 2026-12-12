// Codex requires closed objects with every property present. Uuli's callers may omit fields.
interface Schema {
  type?: string | readonly string[];
  properties?: Record<string, Schema>;
  required?: readonly string[];
  items?: Schema;
  enum?: readonly unknown[];
  [keyword: string]: unknown;
}

function allowsNull(schema: Schema): boolean {
  const type = schema.type;
  return (
    (type === undefined || type === 'null' || (Array.isArray(type) && type.includes('null'))) &&
    (!schema.enum || schema.enum.includes(null))
  );
}

export function codexSchema(schema: Schema): Schema {
  if (schema.items) return { ...schema, items: codexSchema(schema.items) };
  if (!schema.properties) return schema;
  const properties = Object.fromEntries(
    Object.entries(schema.properties).map(([key, field]) => {
      const child = codexSchema(field);
      const optional = !schema.required?.includes(key) && !allowsNull(field);
      return [key, optional ? { anyOf: [child, { type: 'null' }] } : child];
    })
  );
  return { ...schema, properties, required: Object.keys(properties), additionalProperties: false };
}

/** Omit only the nulls introduced for Codex. A caller that accepts null still receives it. */
export function restoreOptionalFields(value: unknown, schema: Schema): void {
  if (Array.isArray(value) && schema.items) {
    for (const item of value) restoreOptionalFields(item, schema.items);
  } else if (value && typeof value === 'object' && schema.properties) {
    const object = value as Record<string, unknown>;
    for (const [key, field] of Object.entries(schema.properties)) {
      if (object[key] === null && !schema.required?.includes(key) && !allowsNull(field))
        delete object[key];
      else if (Object.hasOwn(object, key)) restoreOptionalFields(object[key], field);
    }
  }
}
