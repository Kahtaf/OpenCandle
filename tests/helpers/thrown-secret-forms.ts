/**
 * Every form a tool can throw a configured key in, for the secret-redaction
 * tests of each path that runs tools. Use a fake key only.
 */
export interface ThrownSecretForm {
  name: string;
  /** A tool `execute` that throws the key in this form. */
  execute: () => Promise<never>;
  /** What the redacted thrown value must still be. */
  check: (thrown: unknown) => void;
}

export function thrownSecretForms(key: string): ThrownSecretForm[] {
  const isErrorNamed = (thrown: unknown, type: ErrorConstructor, name: string) => {
    if (!(thrown instanceof type)) throw new Error(`expected a ${type.name}`);
    if (thrown.name !== name) throw new Error(`expected the name ${name}, got ${thrown.name}`);
    if (!thrown.message.includes("[REDACTED]")) throw new Error("expected a redacted message");
  };
  class ProviderError extends Error {
    override name = "ProviderError";
  }
  return [
    {
      name: "a thrown string",
      execute: async () => {
        throw `provider said ${key}`;
      },
      check: (thrown) => {
        if (thrown !== "provider said [REDACTED]") throw new Error(`got ${String(thrown)}`);
      },
    },
    {
      name: "a thrown plain object",
      execute: async () => {
        throw { message: `rejected ${key}`, request: { url: `https://x.test/?token=${key}` } };
      },
      check: () => {},
    },
    {
      name: "an Error with a cause chain",
      execute: async () => {
        throw new Error("lookup failed", {
          cause: new TypeError(`fetch ${key} failed`, { cause: { detail: `key ${key}` } }),
        });
      },
      check: (thrown) => {
        if (!(thrown instanceof Error) || !(thrown.cause instanceof TypeError)) {
          throw new Error("expected the Error and its TypeError cause to stay Errors");
        }
        isErrorNamed(thrown.cause, TypeError, "TypeError");
      },
    },
    {
      name: "an Error subclass with extra own fields",
      execute: async () => {
        throw Object.assign(new ProviderError(`denied ${key}`), {
          status: 401,
          url: `https://x.test/?apikey=${key}`,
          body: { echo: key },
        });
      },
      check: (thrown) => {
        isErrorNamed(thrown, ProviderError, "ProviderError");
        if ((thrown as { status?: unknown }).status !== 401) throw new Error("status lost");
      },
    },
    {
      name: "an AggregateError",
      execute: async () => {
        throw new AggregateError([new Error(`first ${key}`), `second ${key}`], `all ${key}`);
      },
      check: (thrown) => {
        isErrorNamed(thrown, AggregateError, "AggregateError");
        const [first] = (thrown as AggregateError).errors;
        isErrorNamed(first, Error, "Error");
      },
    },
    {
      name: "a frozen Error",
      execute: async () => {
        throw Object.freeze(Object.assign(new ProviderError(`frozen ${key}`), { code: "E_KEY" }));
      },
      check: (thrown) => {
        isErrorNamed(thrown, ProviderError, "ProviderError");
        if ((thrown as { code?: unknown }).code !== "E_KEY") throw new Error("code lost");
      },
    },
    {
      name: "an Error that is its own cause, inside a list that holds itself",
      execute: async () => {
        const error = new Error(`loop ${key}`);
        const list: unknown[] = [error, `item ${key}`];
        list.push(list);
        throw Object.assign(error, { cause: error, list });
      },
      check: (thrown) => {
        isErrorNamed(thrown, Error, "Error");
        if ((thrown as Error).cause !== thrown) throw new Error("expected the same Error as cause");
      },
    },
    {
      name: "a synchronous throw from a non-async execute",
      execute: (() => {
        throw new Error(`sync ${key}`);
      }) as () => Promise<never>,
      check: (thrown) => isErrorNamed(thrown, Error, "Error"),
    },
  ];
}

/**
 * Every string reachable from a value: own properties enumerable or not
 * (getters such as an Error's `stack` included), Map keys and values, and Set
 * members.
 */
export function reachableStrings(value: unknown, seen = new Set<unknown>()): string[] {
  if (typeof value === "string") return [value];
  if (value === null || typeof value !== "object" || seen.has(value)) return [];
  seen.add(value);
  const nested: unknown[] = [];
  if (value instanceof Map) for (const [k, v] of value) nested.push(k, v);
  if (value instanceof Set) for (const v of value) nested.push(v);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === "string") nested.push(key);
    nested.push(Reflect.get(value, key));
  }
  if (value instanceof Error) nested.push(value.name);
  return nested.flatMap((item) => reachableStrings(item, seen));
}

/** Whether any reachable string holds a run of 6 or more of the key's characters. */
export function leaksKey(value: unknown, key: string): boolean {
  const lowerKey = key.toLowerCase();
  return reachableStrings(value).some((text) => {
    const lower = text.toLowerCase();
    for (let start = 0; start + 6 <= lower.length; start++) {
      if (lowerKey.includes(lower.slice(start, start + 6))) return true;
    }
    return false;
  });
}
