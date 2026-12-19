import { describe, expect, it } from 'vitest';
import { redactObject, redactSecrets } from '../src/core/redact.js';

describe('redactSecrets', () => {
  it('redacts all 10 secret pattern classes', () => {
    const orkToken = 'ork_AbCdEfGhIjKlMnOpQrStUvWxYz012345';
    const antKey = 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz123456';
    const skKey = 'sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz123456';
    const ghToken = 'ghp_AbCdEfGhIjKlMnOpQrStUvWxYz1234567890';
    const awsKey = 'AKIA1234567890ABCDEF';
    const googleKey = 'AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGt2E9';
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZ18xMjM0NTYifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const authHeader = 'Authorization: Bearer my-super-secret-bearer-value';
    const basicHeader = 'Authorization: Basic dXNlcjpwYXNzd29yZA==';
    const envAssign = 'password="supersecretvalue123"';
    const pemBlock = [
      '-----BEGIN PRIVATE KEY-----',
      'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7',
      '-----END PRIVATE KEY-----',
    ].join('\n');

    expect(redactSecrets(`token ${orkToken}`)).toEqual({
      text: 'token [REDACTED:orknex_token]',
      redacted: true,
    });
    expect(redactSecrets(`key ${antKey}`)).toEqual({
      text: 'key [REDACTED:anthropic_key]',
      redacted: true,
    });
    expect(redactSecrets(`key ${skKey}`)).toEqual({
      text: 'key [REDACTED:api_key]',
      redacted: true,
    });
    expect(redactSecrets(`gh ${ghToken}`)).toEqual({
      text: 'gh [REDACTED:github_token]',
      redacted: true,
    });
    expect(redactSecrets(`aws ${awsKey}`)).toEqual({
      text: 'aws [REDACTED:aws_key]',
      redacted: true,
    });
    expect(redactSecrets(`gcp ${googleKey}`)).toEqual({
      text: 'gcp [REDACTED:google_key]',
      redacted: true,
    });
    expect(redactSecrets(`jwt ${jwt}`)).toEqual({
      text: 'jwt [REDACTED:jwt]',
      redacted: true,
    });
    expect(redactSecrets(authHeader)).toEqual({
      text: 'Authorization: Bearer [REDACTED:auth_header]',
      redacted: true,
    });
    expect(redactSecrets(basicHeader)).toEqual({
      text: 'Authorization: Basic [REDACTED:auth_header]',
      redacted: true,
    });
    expect(redactSecrets(envAssign)).toEqual({
      text: 'password="[REDACTED:secret_assignment]"',
      redacted: true,
    });
    expect(redactSecrets(`pem:\n${pemBlock}\ndone`)).toEqual({
      text: 'pem:\n[REDACTED:private_key]\ndone',
      redacted: true,
    });
  });

  it('enforces strict pattern ordering (ork_ first, sk-ant- before generic sk-)', () => {
    const orkToken = 'ork_1234567890abcdefghijklmnop';
    const antKey = 'sk-ant-1234567890abcdefghijklmnop';
    const genericSk = 'sk-1234567890abcdefghijklmnop';

    const r1 = redactSecrets(`ORKNEX_SESSION_TOKEN=${orkToken}`);
    expect(r1.redacted).toBe(true);
    expect(r1.text).toBe('ORKNEX_SESSION_TOKEN=[REDACTED:orknex_token]');

    const r2 = redactSecrets(`Authorization: Bearer ${orkToken}`);
    expect(r2.redacted).toBe(true);
    expect(r2.text).toBe('Authorization: Bearer [REDACTED:orknex_token]');

    const r3 = redactSecrets(`ANTHROPIC_API_KEY=${antKey} OPENAI_API_KEY=${genericSk}`);
    expect(r3.redacted).toBe(true);
    expect(r3.text).toBe(
      'ANTHROPIC_API_KEY=[REDACTED:anthropic_key] OPENAI_API_KEY=[REDACTED:api_key]',
    );
  });

  it('redacts GitHub token variants and various env/config secret assignments', () => {
    for (const prefix of ['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_']) {
      const token = `${prefix}1234567890abcdefghij`;
      const res = redactSecrets(token);
      expect(res.redacted).toBe(true);
      expect(res.text).toBe('[REDACTED:github_token]');
    }

    const assignments = redactSecrets(
      "passwd: 'secretpass1'\nsecret=mytopsecret9\napi-key: '1234567890'\nprivate_key=abcdef123456",
    );
    expect(assignments.redacted).toBe(true);
    expect(assignments.text).toBe(
      "passwd: '[REDACTED:secret_assignment]'\nsecret=[REDACTED:secret_assignment]\napi-key: '[REDACTED:secret_assignment]'\nprivate_key=[REDACTED:secret_assignment]",
    );
  });

  it('leaves benign text untouched with redacted=false', () => {
    const benign =
      'Hello team, please run npm test in /Users/you/projects/orknex and check PR #42.';
    expect(redactSecrets(benign)).toEqual({
      text: benign,
      redacted: false,
    });
  });

  it('redacts nested values in objects and arrays via redactObject', () => {
    const input = {
      ok: true,
      count: 3,
      headers: ['Authorization: Bearer top-secret-bearer-token'],
      nested: {
        token: 'ork_AbCdEfGhIjKlMnOpQrStUvWxYz012345',
        note: 'safe message',
      },
    };

    const output = redactObject(input);
    expect(output).toEqual({
      ok: true,
      count: 3,
      headers: ['Authorization: Bearer [REDACTED:auth_header]'],
      nested: {
        token: '[REDACTED:orknex_token]',
        note: 'safe message',
      },
    });
  });

  it('redacts PEM inside assignment, JSON-serialized secret keys, quoted Bearer headers, and trailing hyphens', () => {
    const pemInAssign = [
      'private_key="-----BEGIN PRIVATE KEY-----',
      'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7',
      '-----END PRIVATE KEY-----"',
    ].join('\n');
    const pemRes = redactSecrets(pemInAssign);
    expect(pemRes.redacted).toBe(true);
    expect(pemRes.text).toBe('private_key="[REDACTED:private_key]"');

    const jsonAudit = JSON.stringify({
      password: 'supersecretvalue123',
      note: 'safe',
    });
    const jsonRes = redactSecrets(jsonAudit);
    expect(jsonRes.redacted).toBe(true);
    expect(jsonRes.text).not.toContain('supersecretvalue123');

    const quotedBearer = redactSecrets('Authorization: Bearer "my-secret-bearer-token"');
    expect(quotedBearer.redacted).toBe(true);
    expect(quotedBearer.text).toBe('Authorization: Bearer "[REDACTED:auth_header]"');

    for (const scheme of ['Basic', 'Bearer']) {
      const jsonHeader = redactSecrets(JSON.stringify({ headers: { Authorization: `${scheme} dXNlcjpzM2NyZXQtdmFsdWU=` } }));
      expect(jsonHeader.redacted).toBe(true);
      expect(jsonHeader.text).not.toContain('dXNlcjpzM2NyZXQtdmFsdWU');
      expect(jsonHeader.text).toContain(`"Authorization":"${scheme} [REDACTED:auth_header]"`);
    }

    const quotedSpaceSecret = redactSecrets('password="correct horse battery staple"');
    expect(quotedSpaceSecret.redacted).toBe(true);
    expect(quotedSpaceSecret.text).toBe('password="[REDACTED:secret_assignment]"');

    const hyphenEndToken = 'ork_AbCdEfGhIjKlMnOpQrStUvWxYz01234-';
    const hyphenRes = redactSecrets(`token=${hyphenEndToken}`);
    expect(hyphenRes.redacted).toBe(true);
    expect(hyphenRes.text).toBe('token=[REDACTED:orknex_token]');
  });
});

describe('redaction linear-time and url_credentials', () => {
  const inputs = ['a-', 'a.', 'a+', 'xox', 'AKIA', 'sk_live_', 'ya29.', 'Bearer ', 'aws_secret_access_key=', 'a:'];
  for (const unit of inputs) {
    it(`stays fast on 240 KB of ${JSON.stringify(unit)}`, () => {
      const text = unit.repeat(Math.ceil(240_000 / unit.length));
      const start = performance.now();
      redactSecrets(text);
      expect(performance.now() - start).toBeLessThan(200);
    });
  }

  it('redacts credentials in URLs including empty user', () => {
    expect(redactSecrets('postgres://user:pass@host/db').text).toBe(
      'postgres://[REDACTED:url_credentials]@host/db',
    );
    expect(redactSecrets('redis://:pw@host').text).toBe('redis://[REDACTED:url_credentials]@host');
  });

  it('leaves URLs without credentials unchanged', () => {
    for (const u of ['postgres://localhost:5432/db', 'https://example.com/a:b']) {
      expect(redactSecrets(u)).toEqual({ text: u, redacted: false });
    }
  });
});

describe('vendor token patterns (GitHub fine-grained, GitLab, npm, Hugging Face)', () => {
  const A36 = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
  it.each([
    [`github_pat_11ABCDEFG0123456789abc_${A36}${A36}`.slice(0, 93), 'github_token'],
    ['glpat-AbCdEfGhIj_KlMnOpQr-12', 'gitlab_token'],
    [`npm_${A36}`, 'npm_token'],
    ['hf_AbCdEfGhIjKlMnOpQrStUvWxYzAbCdEfGh', 'huggingface_token'],
  ])('redacts %s', (token, label) => {
    expect(redactSecrets(`use ${token} now`)).toEqual({ text: `use [REDACTED:${label}] now`, redacted: true });
  });
  it.each([
    'the npm_install step and npm_config_cache dir',
    'hf_hub_download and hf_transfer flags',
    'shelf_life github_pat_ glpat- npm_ hf_',
    'npm_lifecycle_event runs the build script',
    `npm_${A36}X is not the 36-char npm format`,
    'my_hf_AbCdEfGhIjKlMnOpQrStUvWxYzAbCdEfGh is part of an identifier',
  ])('leaves ordinary text alone: %s', (text) => {
    expect(redactSecrets(text)).toEqual({ text, redacted: false });
  });
});

describe('redactSecrets: provider tokens and password variables (security scan V3)', () => {
  // Fixtures are built by concatenation so secret scanners do not flag this file.
  const tail = (n: number, alphabet = 'AbCdEfGhJk0123456789'): string =>
    Array.from({ length: n }, (_v, i) => alphabet[i % alphabet.length]).join('');

  it.each([
    ['xai', 'xai' + '-' + tail(40), 'xai_key'],
    ['sendgrid', 'SG' + '.' + tail(22) + '.' + tail(43), 'sendgrid_key'],
    ['digitalocean', 'dop' + '_v1_' + tail(64, '0123456789abcdef'), 'digitalocean_token'],
    ['google refresh', '1/' + '/0' + tail(40) + '-_x', 'google_refresh_token'],
  ])('%s token', (_label, secret, marker) => {
    const res = redactSecrets(`value ${secret} end`);
    expect(res).toEqual({ text: `value [REDACTED:${marker}] end`, redacted: true });
  });

  it.each([
    ['DB_PASS=', 'DB_PASS='],
    ['DB_PASSWORD=', 'DB_PASSWORD='],
    ['MYSQL_PWD=', 'MYSQL_PWD='],
    ['PGPASSWORD=', 'PGPASSWORD='],
    ['PASSPHRASE=', 'PASSPHRASE='],
    ['export SMTP_PASS=', 'export SMTP_PASS='],
  ])('%s assignment', (prefix, kept) => {
    const res = redactSecrets(prefix + 'hunter' + '2-Very-Long');
    expect(res.redacted).toBe(true);
    expect(res.text).toBe(`${kept}[REDACTED:secret_assignment]`);
  });

  it('leaves look-alikes alone', () => {
    for (const text of ['bypass=enabled-for-now', 'compass: northeast', 'SG.short.x', 'xai-short', 'http://1//0abc']) {
      expect(redactSecrets(text)).toEqual({ text, redacted: false });
    }
  });
});

describe('redactSecrets: unterminated private key blocks', () => {
  it('redacts from an unterminated BEGIN header to the end of the text', () => {
    const truncated = 'log start\n-----BEGIN RSA PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nkeepgoing';
    expect(redactSecrets(truncated)).toEqual({
      text: 'log start\n[REDACTED:private_key]',
      redacted: true,
    });
  });

  it('keeps a complete block as before and leaves text after it intact', () => {
    const complete = '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\ntail text';
    expect(redactSecrets(complete)).toEqual({
      text: '[REDACTED:private_key]\ntail text',
      redacted: true,
    });
  });

  it('stays linear on a 200 KB unterminated block and on many headers without an END line', () => {
    const body = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7'.repeat(Math.ceil(200_000 / 52));
    const start = performance.now();
    const res = redactSecrets(`-----BEGIN PRIVATE KEY-----\n${body}`);
    expect(performance.now() - start).toBeLessThan(200);
    expect(res.text).toBe('[REDACTED:private_key]');

    const headers = '-----BEGIN PRIVATE KEY-----\n'.repeat(6_000);
    const start2 = performance.now();
    const res2 = redactSecrets(headers);
    expect(performance.now() - start2).toBeLessThan(200);
    expect(res2.text).toBe('[REDACTED:private_key]');
  });
});

describe('redactSecrets: short key-named secret values', () => {
  it('redacts short quoted values under password/secret/token keys', () => {
    expect(redactSecrets('{"password": "hunter2"}')).toEqual({
      text: '{"password": "[REDACTED:secret_assignment]"}',
      redacted: true,
    });
    expect(redactSecrets('{"password": "abcd"}').text).toBe('{"password": "[REDACTED:secret_assignment]"}');
  });

  it('redacts short unquoted values behind a bare equals sign', () => {
    expect(redactSecrets('password=abcd')).toEqual({
      text: 'password=[REDACTED:secret_assignment]',
      redacted: true,
    });
    expect(redactSecrets('token=abc1 next=1')).toEqual({
      text: 'token=[REDACTED:secret_assignment] next=1',
      redacted: true,
    });
  });

  it('does not redact ordinary prose that mentions the key name', () => {
    const prose = 'password: please enter it';
    expect(redactSecrets(prose)).toEqual({ text: prose, redacted: false });
    const prose2 = 'Set the token: the value is printed once.';
    expect(redactSecrets(prose2)).toEqual({ text: prose2, redacted: false });
  });

  it('still uses the 8+ rule for unquoted values after a colon', () => {
    expect(redactSecrets('password: hunter2').redacted).toBe(false);
    expect(redactSecrets('password: hunter22').text).toBe('password: [REDACTED:secret_assignment]');
  });
});
