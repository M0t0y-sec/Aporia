import { BridgeError, codePointLength, isRecord, utf8ByteLength } from "./contracts";

export const MAX_STRUCTURED_OUTPUT_BYTES = 64 * 1024;

type JsonSchema = boolean | Record<string, unknown>;

const MAX_DEPTH = 12;
const MAX_OBJECT_KEYS = 256;
const MAX_ARRAY_ITEMS = 32;
const MAX_STRING_LENGTH = 4096;
const UNSUPPORTED_KEYWORDS = [
  "$ref",
  "allOf",
  "anyOf",
  "oneOf",
  "not",
  "if",
  "then",
  "else",
  "pattern",
  "format",
  "prefixItems",
  "contains",
  "minContains",
  "maxContains",
  "uniqueItems",
  "propertyNames",
  "patternProperties",
  "dependentRequired",
  "dependentSchemas",
  "dependencies",
  "additionalItems",
  "unevaluatedProperties",
  "unevaluatedItems",
] as const;

function schemaError(message: string): never {
  throw new BridgeError("model_error", `output_schema cannot be synthesized: ${message}`);
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function asSchema(value: unknown, label: string): JsonSchema {
  if (typeof value === "boolean" || isRecord(value)) {
    return value;
  }
  return schemaError(`${label} must be a schema`);
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((entry, index) => deepEqual(entry, right[index]));
  }
  if (isRecord(left) && isRecord(right)) {
    const leftKeys = Object.keys(left);
    return leftKeys.length === Object.keys(right).length
      && leftKeys.every((key) => hasOwn(right, key) && deepEqual(left[key], right[key]));
  }
  return false;
}

function valueMatchesType(value: unknown, type: string): boolean {
  switch (type) {
    case "object":
      return isRecord(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    default:
      return false;
  }
}

export function matchesSchema(value: unknown, schema: JsonSchema): boolean {
  if (typeof schema === "boolean") {
    return schema;
  }
  if (hasOwn(schema, "const") && !deepEqual(value, schema.const)) {
    return false;
  }
  if (
    Array.isArray(schema.enum)
    && !schema.enum.some((candidate) => deepEqual(value, candidate))
  ) {
    return false;
  }
  if (schema.type !== undefined) {
    const types = typeof schema.type === "string"
      ? [schema.type]
      : Array.isArray(schema.type)
        ? schema.type.filter((entry): entry is string => typeof entry === "string")
        : [];
    if (types.length === 0 || !types.some((type) => valueMatchesType(value, type))) {
      return false;
    }
  }
  if (typeof value === "string") {
    const length = codePointLength(value);
    if (typeof schema.minLength === "number" && length < schema.minLength) {
      return false;
    }
    if (typeof schema.maxLength === "number" && length > schema.maxLength) {
      return false;
    }
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      return false;
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      return false;
    }
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) {
      return false;
    }
    if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) {
      return false;
    }
    if (typeof schema.multipleOf === "number") {
      const quotient = value / schema.multipleOf;
      if (schema.multipleOf <= 0 || Math.abs(quotient - Math.round(quotient)) > 1e-9) {
        return false;
      }
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      return false;
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      return false;
    }
    if (typeof schema.items === "boolean" || isRecord(schema.items)) {
      if (!value.every((entry) => matchesSchema(entry, schema.items as JsonSchema))) {
        return false;
      }
    }
  }
  if (isRecord(value)) {
    const keys = Object.keys(value);
    if (typeof schema.minProperties === "number" && keys.length < schema.minProperties) {
      return false;
    }
    if (typeof schema.maxProperties === "number" && keys.length > schema.maxProperties) {
      return false;
    }
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key === "string" && !hasOwn(value, key)) {
          return false;
        }
      }
    }
    const properties = isRecord(schema.properties) ? schema.properties : {};
    for (const key of keys) {
      if (hasOwn(properties, key)) {
        const propertySchema = properties[key];
        if (typeof propertySchema !== "boolean" && !isRecord(propertySchema)) {
          return false;
        }
        if (!matchesSchema(value[key], propertySchema)) {
          return false;
        }
      } else if (schema.additionalProperties === false) {
        return false;
      } else if (typeof schema.additionalProperties === "boolean" || isRecord(schema.additionalProperties)) {
        if (!matchesSchema(value[key], schema.additionalProperties)) {
          return false;
        }
      }
    }
  }
  return true;
}

function assertSupported(schema: JsonSchema): void {
  if (!isRecord(schema)) {
    return;
  }
  for (const keyword of UNSUPPORTED_KEYWORDS) {
    if (hasOwn(schema, keyword)) {
      schemaError(`keyword ${keyword} is not supported by the mock backend`);
    }
  }
}

function chooseType(schema: Record<string, unknown>): string {
  const supported = ["object", "array", "string", "integer", "number", "boolean", "null"];
  if (typeof schema.type === "string") {
    if (!supported.includes(schema.type)) {
      return schemaError(`unsupported type ${schema.type}`);
    }
    return schema.type;
  }
  if (Array.isArray(schema.type)) {
    const selected = schema.type.find((entry) =>
      typeof entry === "string" && supported.includes(entry)
    );
    if (typeof selected === "string") {
      return selected;
    }
    return schemaError("type array contains no supported type");
  }
  if (hasOwn(schema, "properties") || hasOwn(schema, "required")) {
    return "object";
  }
  if (hasOwn(schema, "items") || hasOwn(schema, "minItems")) {
    return "array";
  }
  if (hasOwn(schema, "minLength") || hasOwn(schema, "maxLength")) {
    return "string";
  }
  if (hasOwn(schema, "minimum") || hasOwn(schema, "maximum") || hasOwn(schema, "multipleOf")) {
    return "number";
  }
  return "null";
}

function generateNumber(schema: Record<string, unknown>, integer: boolean): number {
  const multiple = typeof schema.multipleOf === "number" ? schema.multipleOf : undefined;
  if (multiple !== undefined && multiple <= 0) {
    return schemaError("multipleOf must be positive");
  }
  let lower = typeof schema.minimum === "number" ? schema.minimum : Number.NEGATIVE_INFINITY;
  let upper = typeof schema.maximum === "number" ? schema.maximum : Number.POSITIVE_INFINITY;
  if (typeof schema.exclusiveMinimum === "number") {
    lower = Math.max(lower, schema.exclusiveMinimum + (integer ? 1 : Number.EPSILON));
  }
  if (typeof schema.exclusiveMaximum === "number") {
    upper = Math.min(upper, schema.exclusiveMaximum - (integer ? 1 : Number.EPSILON));
  }
  if (lower > upper) {
    return schemaError("numeric bounds are unsatisfiable");
  }
  let value = 0;
  if (value < lower) {
    value = lower;
  }
  if (value > upper) {
    value = upper;
  }
  if (integer) {
    value = Math.ceil(value);
  }
  if (multiple !== undefined) {
    value = Math.ceil(value / multiple) * multiple;
    if (integer) {
      value = Math.round(value);
    }
  }
  if (!Number.isFinite(value) || value < lower || value > upper) {
    return schemaError("numeric constraints cannot be satisfied");
  }
  return value;
}

function generateValue(
  schema: JsonSchema,
  root: JsonSchema,
  depth: number,
): unknown {
  if (schema === true) {
    return null;
  }
  if (schema === false) {
    return schemaError("false schema accepts no value");
  }
  if (depth > MAX_DEPTH) {
    return schemaError("schema nesting exceeds the mock limit");
  }
  assertSupported(schema);
  if (hasOwn(schema, "const")) {
    return JSON.parse(JSON.stringify(schema.const)) as unknown;
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return JSON.parse(JSON.stringify(schema.enum[0])) as unknown;
  }
  if (hasOwn(schema, "default")) {
    const candidate = JSON.parse(JSON.stringify(schema.default)) as unknown;
    if (matchesSchema(candidate, schema)) {
      return candidate;
    }
  }

  let generated: unknown;
  switch (chooseType(schema)) {
    case "object": {
      const properties = isRecord(schema.properties) ? schema.properties : {};
      const required = Array.isArray(schema.required)
        ? schema.required.filter((entry): entry is string => typeof entry === "string")
        : [];
      const minimum = typeof schema.minProperties === "number" ? schema.minProperties : 0;
      const maximum = Math.min(
        typeof schema.maxProperties === "number" ? schema.maxProperties : MAX_OBJECT_KEYS,
        MAX_OBJECT_KEYS,
      );
      if (minimum > maximum || required.length > maximum) {
        return schemaError("object property bounds cannot be satisfied");
      }
      const object: Record<string, unknown> = {};
      const orderedKeys = [
        ...required,
        ...Object.keys(properties).filter((key) => !required.includes(key)),
      ];
      for (const key of orderedKeys) {
        if (Object.keys(object).length >= maximum) {
          if (required.includes(key)) {
            return schemaError("required properties exceed maxProperties");
          }
          break;
        }
        const isRequired = required.includes(key);
        const propertySchema = hasOwn(properties, key)
          ? asSchema(properties[key], `properties.${key}`)
          : schema.additionalProperties === undefined
            ? true
            : asSchema(schema.additionalProperties, "additionalProperties");
        if (propertySchema === false) {
          if (isRequired) {
            return schemaError(`required property ${key} is rejected`);
          }
          continue;
        }
        try {
          Object.defineProperty(object, key, {
            value: generateValue(propertySchema, root, depth + 1),
            enumerable: true,
            configurable: true,
            writable: true,
          });
        } catch (error) {
          if (isRequired || !(error instanceof BridgeError)) {
            throw error;
          }
        }
      }
      let suffix = 1;
      while (Object.keys(object).length < minimum) {
        if (schema.additionalProperties === false) {
          return schemaError("minProperties cannot be met with additionalProperties=false");
        }
        const key = `_additional_${suffix}`;
        suffix += 1;
        const additionalSchema = schema.additionalProperties === undefined
          ? true
          : asSchema(schema.additionalProperties, "additionalProperties");
        Object.defineProperty(object, key, {
          value: generateValue(additionalSchema, root, depth + 1),
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
      generated = object;
      break;
    }
    case "array": {
      const minimum = typeof schema.minItems === "number" ? schema.minItems : 0;
      const maximum = Math.min(
        typeof schema.maxItems === "number" ? schema.maxItems : MAX_ARRAY_ITEMS,
        MAX_ARRAY_ITEMS,
      );
      if (minimum > maximum) {
        return schemaError("array length bounds cannot be satisfied");
      }
      const itemSchema = schema.items === undefined ? true : asSchema(schema.items, "items");
      if (itemSchema === false && minimum > 0) {
        return schemaError("minimum array length requires items but items is false");
      }
      generated = Array.from(
        { length: minimum },
        () => generateValue(itemSchema, root, depth + 1),
      );
      break;
    }
    case "string": {
      const minimum = typeof schema.minLength === "number" ? schema.minLength : 0;
      const maximum = typeof schema.maxLength === "number" ? schema.maxLength : MAX_STRING_LENGTH;
      if (minimum > maximum || minimum > MAX_STRING_LENGTH) {
        return schemaError("string length bounds cannot be satisfied");
      }
      generated = "a".repeat(minimum);
      break;
    }
    case "integer":
      generated = generateNumber(schema, true);
      break;
    case "number":
      generated = generateNumber(schema, false);
      break;
    case "boolean":
      generated = false;
      break;
    default:
      generated = null;
      break;
  }
  if (!matchesSchema(generated, schema)) {
    return schemaError("generated value does not satisfy the schema");
  }
  return generated;
}

export function synthesizeStructuredData(
  outputSchema: Record<string, unknown>,
): Record<string, unknown> {
  const generated = generateValue(outputSchema, outputSchema, 0);
  if (!isRecord(generated)) {
    return schemaError("the structured result root must be an object");
  }
  const byteSize = utf8ByteLength(JSON.stringify(generated));
  if (byteSize > MAX_STRUCTURED_OUTPUT_BYTES) {
    throw new BridgeError(
      "model_error",
      "structured output exceeds the inline IPC limit",
      false,
      { byte_size: byteSize, max_bytes: MAX_STRUCTURED_OUTPUT_BYTES },
    );
  }
  return generated;
}
