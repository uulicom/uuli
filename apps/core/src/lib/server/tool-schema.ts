// Walk schema positions only. Property names and literal values can themselves be
// called "description", "$schema" or "examples".
export function compactSchema(
  schema: unknown,
  descriptionLimit = 512,
  omitPatterns = false
): unknown {
  const visit = (child: unknown): unknown => compactSchema(child, descriptionLimit, omitPatterns);
  if (Array.isArray(schema)) return schema.map(visit);
  if (!schema || typeof schema !== 'object') return schema;
  return Object.fromEntries(
    Object.entries(schema).flatMap(([key, value]) => {
      switch (key) {
        case 'description':
          if (!descriptionLimit || typeof value !== 'string') return [];
          if (value.length > descriptionLimit) value = value.slice(0, descriptionLimit - 1) + '…';
          break;
        case 'pattern':
          if (omitPatterns) return [];
          break;
        case '$schema':
        case '$comment':
        case 'examples':
        case 'title':
          return [];
        case 'properties':
        case 'patternProperties':
        case 'dependencies':
        case 'dependentSchemas':
        case '$defs':
        case 'definitions':
          if (value && typeof value === 'object')
            value = Object.fromEntries(
              Object.entries(value).map(([name, child]) => [name, visit(child)])
            );
          break;
        case 'dependentRequired':
        case 'enum':
        case 'const':
        case 'default':
          break;
        default:
          value = visit(value);
      }
      return [[key, value]];
    })
  );
}
