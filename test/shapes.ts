/**
A check that a value has type T.
*/
type Guard<T> = (value: unknown) => value is T;

/**
One check for every field of T, optional ones included.
*/
type Fields<T> = { readonly [Name in keyof T]-?: Guard<T[Name]> };

const isString = (value: unknown): value is string => typeof value === "string";

const isNumber = (value: unknown): value is number => typeof value === "number";

const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const listOf =
  <T>(isItem: Guard<T>): Guard<T[]> =>
  (value): value is T[] =>
    Array.isArray(value) && value.every((item) => isItem(item));

const recordOf =
  <T>(isItem: Guard<T>): Guard<Record<string, T>> =>
  (value): value is Record<string, T> =>
    isRecord(value) && Object.values(value).every((item) => isItem(item));

const optional =
  <T>(isPresent: Guard<T>): Guard<T | undefined> =>
  (value): value is T | undefined =>
    value === undefined || isPresent(value);

// Fields the shape does not name are left alone, so a test still sees them in the value.
const shapeOf =
  <T extends object>(fields: Fields<T>): Guard<T> =>
  (value): value is T =>
    isRecord(value) &&
    Object.entries<Guard<unknown>>(fields).every(([name, isField]) => isField(value[name]));

/**
A package.json whose scripts can be looked up by name.
*/
const hasScripts = shapeOf<{ scripts: Record<string, string> }>({ scripts: recordOf(isString) });

/**
The value itself once it passes the check; otherwise an error that names what it should have been.
*/
const checked = <T>(value: unknown, isExpected: Guard<T>, expected: string): T => {
  if (!isExpected(value)) throw new TypeError(`not ${expected}: ${JSON.stringify(value)}`);
  return value;
};

/**
JSON text, parsed and checked.
*/
const parseChecked = <T>(text: string, isExpected: Guard<T>, expected: string): T =>
  checked(JSON.parse(text), isExpected, expected);

export {
  checked,
  hasScripts,
  isBoolean,
  isNumber,
  isRecord,
  isString,
  listOf,
  optional,
  parseChecked,
  recordOf,
  shapeOf,
};
