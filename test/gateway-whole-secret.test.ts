// What goes back to the caller is matched against whole secrets only (docs/security.md, "Threat model"). Pipedrive's data is
// passed on as it came: a text that only shares some characters with a secret is ordinary data, so nothing in it is
// replaced and nothing is withheld, and the answer is the same whatever the secrets of the instance. The whole
// secret, in each of its forms, is still removed, and audit records still have every piece of it redacted. The
// secrets of an instance: the API token, or with OAuth access the client secret, the refresh token (its secret part)
// and the one Pipedrive rotates to, and the access token; the host's pseudonym key; and the Basic credentials made
// from the client id and secret (matched whole only).
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FRAGMENT_LENGTH, redactDeep, SecretRedactor } from '../src/errors.js';
import { createPipedriveGateway } from '../src/gateway.js';
import { TOKEN_URL } from '../src/pipedrive/client.js';
import { connect, texts } from './helpers.js';

/** Vendor-like secrets that our own texts share nothing with. The third has a quote, a backslash and a slash. */
const KEY = 'Zq7pX2vK9mWb4TnR8yLc3HdJ6fGs1QeU'; // gitleaks:allow
const OTHER_KEY = 'Hd3Lc8yRn4TbWm9Kv2Xp7qZUeQ1sGf6J'; // gitleaks:allow
const ODD_KEY = 'Zq7"pX2\\vK9/mWb4+TnR8=yLc3';
const CLIENT_ID = 'app-client-id-1';
const CLIENT_SECRET = 'Mv8cT3nQw6Lz1RbK5xYh9JdF2gPs7EaU'; // gitleaks:allow
const OTHER_CLIENT_SECRET = 'Tb6nW2qLx9Rc4ZvK8mYd3HsJ7gFp1EaU'; // gitleaks:allow
/** Pipedrive's refresh tokens are `<company id>:<user id>:<secret>`; the ids are not secret. */
const REFRESH_SECRET = 'Qx5vR8nLw3Kz7TbM2cYh6JdF9gPs4EaU'; // gitleaks:allow
const REFRESH = `7001:7002:${REFRESH_SECRET}`;
const PSEUDONYM_KEY = 'Pk4mR9vXw2Lq7ZtN3bHc8YsJ5gFd1KeA'; // gitleaks:allow
const OTHER_PSEUDONYM_KEY = 'Wn5bT8cQx3Mv9RyL2kHd7JsF4gZp6EaU'; // gitleaks:allow
const DOMAIN = 'https://demofirma.pipedrive.com';
const MARKER = '‹redacted›';
const PERSON = 41;

/** A token the stand-in token endpoint makes from a seed: its own per instance, printable, shares nothing with us. */
function tokenFrom(seed: string): string {
  return `Tk${createHash('sha256').update(seed).digest('base64url').slice(0, 30)}`;
}
const accessTokenFor = (refresh: string) => tokenFrom(`access:${refresh}`);
const rotatedSecretFor = (refresh: string) => tokenFrom(`next:${refresh}`);
const BASIC = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A fetch that answers the token endpoint and every other request with the person `PERSON` and `fields`. */
function upstream(fields: Record<string, unknown>, id = PERSON): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input).split('?')[0] ?? '';
    if (url === TOKEN_URL) {
      const refresh = new URLSearchParams(String(init?.body ?? '')).get('refresh_token') ?? '';
      return json({
        access_token: accessTokenFor(refresh),
        token_type: 'Bearer',
        refresh_token: `7001:7002:${rotatedSecretFor(refresh)}`,
        expires_in: 3599,
        api_domain: DOMAIN,
      });
    }
    return json({ success: true, data: { id, ...fields } });
  }) as typeof fetch;
}

interface Options {
  records?: unknown[];
  pseudonymKey?: string;
  /** With the API token `token` instead of OAuth access. */
  token?: string;
  clientSecret?: string;
  refresh?: string;
  id?: number;
}

function gatewayFor(fields: Record<string, unknown> = {}, options: Options = {}) {
  return createPipedriveGateway({
    ...(options.token !== undefined
      ? { apiToken: options.token }
      : {
          oauth: {
            clientId: CLIENT_ID,
            clientSecret: options.clientSecret ?? CLIENT_SECRET,
            refreshToken: options.refresh ?? REFRESH,
            apiDomain: DOMAIN,
          },
        }),
    maxAttempts: 1,
    fetchImpl: upstream(fields, options.id),
    policy: {
      enableWrites: true,
      ...(options.records ? { audit: (record: unknown) => void options.records!.push(record) } : {}),
      ...(options.pseudonymKey ? { pseudonymKey: options.pseudonymKey } : {}),
    },
  } as never);
}

/** Every piece of FRAGMENT_LENGTH characters of a value. */
function pieces(value: string): string[] {
  const out: string[] = [];
  for (let i = 0; i + FRAGMENT_LENGTH <= value.length; i += 1) out.push(value.slice(i, i + FRAGMENT_LENGTH));
  return out;
}

/** A person whose fields hold pieces of a secret, as values and in a list, but never the whole of it. */
function personWithPiecesOf(secret: string) {
  return {
    name: `${secret.slice(0, 6)} ${secret.slice(5, 17)} ${secret.slice(0, -1)}`,
    job_title: secret.slice(10, 16),
    emails: pieces(secret).map(value => ({ value })),
  };
}

/** The person as get_person gives it on. */
const asGiven = (fields: Record<string, unknown>, id = PERSON) => ({ id, ...fields });

/** Each secret of an instance, with how it is made. */
const SECRETS: Array<[string, string, Options]> = [
  ['API token', KEY, { token: KEY }],
  ['client secret', CLIENT_SECRET, {}],
  ['refresh token', REFRESH_SECRET, {}],
  ['rotated refresh token', rotatedSecretFor(REFRESH), {}],
  ['access token', accessTokenFor(REFRESH), {}],
  ['pseudonym key', PSEUDONYM_KEY, { pseudonymKey: PSEUDONYM_KEY }],
];

describe('an answer that holds a piece of a secret', () => {
  for (const [name, secret, options] of SECRETS) {
    it(`is passed on unchanged, as data and as text: ${name}`, async () => {
      const fields = personWithPiecesOf(secret);
      const result = await gatewayFor(fields, options).callTool('get_person', { personId: PERSON });
      expect(result.isError, result.content[0]?.text).toBeUndefined();
      expect(result.structuredContent).toEqual(asGiven(fields));
      expect(result.content[0]?.text.endsWith(JSON.stringify(result.structuredContent))).toBe(true);
      expect(JSON.stringify(result)).not.toContain(MARKER);
    });
  }

  it('is passed on unchanged for a piece of the Basic credentials: their beginning, middle and end', async () => {
    const fields = { name: BASIC.slice(0, 12), job_title: BASIC.slice(8, 30), emails: [{ value: BASIC.slice(-12) }] };
    const result = await gatewayFor(fields).callTool('get_person', { personId: PERSON });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual(asGiven(fields));
  });

  it('is the same answer whatever the secrets of the instance', async () => {
    // Many short values that share five characters with the client secret; one of them shares six.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const values = [...alphabet].map(next => `${CLIENT_SECRET.slice(0, 5)}${next}`);
    expect(values.filter(value => CLIENT_SECRET.includes(value))).toHaveLength(1);
    const fields = { name: values.join(' '), job_title: PSEUDONYM_KEY.slice(0, 12), emails: values.map(value => ({ value })) };
    const result = await gatewayFor(fields, { pseudonymKey: PSEUDONYM_KEY }).callTool('get_person', { personId: PERSON });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual(asGiven(fields));
    const other = gatewayFor(fields, {
      pseudonymKey: OTHER_PSEUDONYM_KEY,
      clientSecret: OTHER_CLIENT_SECRET,
      refresh: `7001:7002:${OTHER_KEY}`,
    });
    expect(result).toEqual(await other.callTool('get_person', { personId: PERSON }));
  });

  it('is not changed in an error text either: an unknown tool and an unknown field are named as they came', async () => {
    const piece = KEY.slice(4, 12);
    for (const call of [
      (gw: ReturnType<typeof gatewayFor>) => gw.callTool(`get_person_${piece}`, {}),
      (gw: ReturnType<typeof gatewayFor>) => gw.callTool('get_person', { personId: PERSON, [piece]: 1 }),
    ]) {
      const result = await call(gatewayFor({}, { token: KEY }));
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain(MARKER);
      expect(result).toEqual(await call(gatewayFor({}, { token: OTHER_KEY })));
    }
  });

  it('is passed on unchanged on the MCP path too', async () => {
    // The server's client has the API token test-api-key.
    const { mcpClient } = await connect({
      [`GET https://api.pipedrive.com/api/v2/persons/${PERSON}`]: { body: { success: true, data: { id: PERSON, name: 'test-a', job_title: 'api-key' } } },
    });
    const result = await mcpClient.callTool({ name: 'pipedrive_get_person', arguments: { personId: PERSON } });
    expect(result.isError).toBeFalsy();
    const text = texts(result).join(' ');
    expect(text).toContain('"name":"test-a"');
    expect(text).toContain('"job_title":"api-key"');
    expect(text).not.toContain(MARKER);
  });
});

describe('the whole secret', () => {
  it('is still removed in each of its forms, from values and texts', async () => {
    const cases: Array<[string, string, Options]> = [
      ...SECRETS,
      ['odd API token', ODD_KEY, { token: ODD_KEY }],
      ['Basic credentials', BASIC, {}],
    ];
    for (const [name, secret, options] of cases) {
      const encoded = encodeURIComponent(secret);
      const escaped = JSON.stringify(secret).slice(1, -1);
      const fields = {
        name: `before ${secret} after`,
        job_title: `https://shop.example/?k=${encoded} ${JSON.stringify({ k: secret })}`,
        emails: [{ value: secret }],
      };
      const result = await gatewayFor(fields, options).callTool('get_person', { personId: PERSON });
      expect(result.isError, name).toBeUndefined();
      expect(result.structuredContent, name).toEqual(
        asGiven({
          name: `before ${MARKER} after`,
          job_title: `https://shop.example/?k=${MARKER} {"k":"${MARKER}"}`,
          emails: [{ value: MARKER }],
        }),
      );
      const serialised = JSON.stringify(result);
      for (const form of [secret, encoded, escaped]) expect(serialised, name).not.toContain(form);
    }
  });

  it('is still removed from an error text, as a field name', async () => {
    const result = await gatewayFor({}, { token: KEY }).callTool('get_person', { personId: PERSON, [KEY]: 1 });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(MARKER);
    expect(JSON.stringify(result)).not.toContain(KEY);
  });
});

// A numeric API token: an id in the input can share a piece with it, or be it whole.
const NUMERIC_KEY = '1234567890123456';
const ID_SHARING_A_PIECE = 12345678;

describe('the values for the host log (resolveChange)', () => {
  it('keep a value that only shares a piece with a secret', () => {
    const change = gatewayFor({}, { token: NUMERIC_KEY }).resolveChange('update_person', { personId: ID_SHARING_A_PIECE, name: 'Nyt navn' });
    expect(change.ok && change.change.values).toEqual({ personId: ID_SHARING_A_PIECE, changed: 'name' });
  });

  it('leave out a value that holds a whole secret', () => {
    const change = gatewayFor({}, { token: NUMERIC_KEY }).resolveChange('update_person', { personId: Number(NUMERIC_KEY), name: 'Nyt navn' });
    expect(change.ok && change.change.values).toEqual({ changed: 'name' });
  });
});

describe('audit records', () => {
  it('still have every piece of the secret redacted: they never go back to the caller', async () => {
    const records: unknown[] = [];
    const gw = gatewayFor({ name: 'Mette Testesen' }, { token: NUMERIC_KEY, records, id: ID_SHARING_A_PIECE });
    const result = await gw.callTool('get_person', { personId: ID_SHARING_A_PIECE });
    // The answer names the id as it came; the record has the piece redacted.
    expect(result.isError, result.content[0]?.text).toBeUndefined();
    expect(result.structuredContent).toEqual({ id: ID_SHARING_A_PIECE, name: 'Mette Testesen' });
    expect(records.length).toBeGreaterThanOrEqual(2);
    const written = JSON.stringify(records);
    expect(written).toContain(MARKER);
    expect(pieces(NUMERIC_KEY).filter(part => written.includes(part))).toEqual([]);
  });
});

describe('SecretRedactor', () => {
  it('matches and redacts whole secrets only; forRecords also takes every piece', () => {
    const redactor = new SecretRedactor().addSecret(KEY);
    const piece = KEY.slice(0, 12);
    expect(redactor.matches(piece)).toBe(false);
    expect(redactor.redact(`a ${piece} b`)).toBe(`a ${piece} b`);
    expect(redactDeep({ [piece]: [piece] }, redactor)).toEqual({ [piece]: [piece] });
    expect(redactor.matches(`a ${KEY} b`)).toBe(true);
    expect(redactor.redact(`a ${KEY} b`)).toBe(`a ${MARKER} b`);

    expect(redactor.forRecords.matches(piece)).toBe(true);
    expect(redactor.forRecords.redact(`a ${piece} b`)).toBe(`a ${MARKER} b`);
    expect(redactor.forRecords.redact(`a ${KEY} b`)).toBe(`a ${MARKER} b`);
    expect(redactDeep({ [piece]: [piece] }, redactor.forRecords)).toEqual({ [MARKER]: [MARKER] });
  });

  it('replaces the longer of two secrets first, so one that contains another is removed whole', () => {
    const redactor = new SecretRedactor().addSecret(KEY.slice(0, 16)).addSecret(KEY);
    expect(redactor.redact(`a ${KEY} b`)).toBe(`a ${MARKER} b`);
    expect(redactor.redact(`a ${KEY.slice(0, 16)} b`)).toBe(`a ${MARKER} b`);
  });

  it('matches a derived value whole and never by piece, in records either', () => {
    // The Basic credentials: base64 of the public client id and the secret, so their beginning is known to anyone
    // who knows the id.
    const derived = Buffer.from(`${CLIENT_ID}:${KEY}`).toString('base64');
    const redactor = new SecretRedactor().addSecret(KEY).addDerived(derived);
    expect(redactor.matches(derived)).toBe(true);
    expect(redactor.redact(`Basic ${derived}`)).toBe(`Basic ${MARKER}`);
    for (const view of [redactor, redactor.forRecords]) {
      for (const part of [derived.slice(0, 12), derived.slice(8, 30), derived.slice(-12)]) {
        expect(view.matches(part), part).toBe(false);
        expect(view.redact(`a ${part} b`), part).toBe(`a ${part} b`);
      }
    }
    // The secret itself is still taken by piece in records.
    expect(redactor.forRecords.matches(KEY.slice(0, 8))).toBe(true);
  });

  it('keeps a derived value derived, and the other secrets, when a secret is let go', () => {
    const token = accessTokenFor(REFRESH);
    const derived = Buffer.from(`${CLIENT_ID}:${KEY}`).toString('base64');
    const redactor = new SecretRedactor().addSecret(KEY).addDerived(derived).addSecret(token);
    redactor.removeSecret(token);
    expect(redactor.matches(token)).toBe(false);
    expect(redactor.forRecords.matches(token.slice(2, 10))).toBe(false);
    expect(redactor.matches(derived)).toBe(true);
    expect(redactor.forRecords.matches(derived.slice(0, 12))).toBe(false);
    expect(redactor.matches(KEY)).toBe(true);
    expect(redactor.forRecords.matches(KEY.slice(0, 8))).toBe(true);
  });
});
