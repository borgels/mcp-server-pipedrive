/*
 * The last check on an answer in a fixed form (a tool with outputSchema): after redaction, the data must still fit the
 * form. Redaction can turn a value that matches the key (a number too) into a marker, and an answer that no longer
 * fits is withheld rather than passed on in a broken form. Shared word for word by the servers with pipeline_by_stage.
 */
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';

const validators = new WeakMap<object, (data: unknown) => boolean>();

/** True when `data` fits `schema` (JSON Schema); the validator is compiled once per schema object. */
export function fitsOutput(schema: object, data: unknown): boolean {
  let check = validators.get(schema);
  if (!check) {
    const compiled = new AjvJsonSchemaValidator().getValidator(schema as never);
    check = (value: unknown) => compiled(value).valid;
    validators.set(schema, check);
  }
  return check(data);
}
