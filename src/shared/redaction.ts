/**
 * 日志与错误脱敏器（AC-13 / 架构 §8 三条硬规则）。
 * 纯函数集合，无副作用——host 侧所有 logger 输出与错误消息上抛前过这里。
 */

/** 掩码规则（QA 契约 §7.2-3）：长度 <=8 全掩（短值全掩防泄露）；>8 保留前 4 字符 + '****'。 */
export function maskSecret(secret: string): string {
  if (secret.length <= 8) return '****';
  return `${secret.slice(0, 4)}****`;
}

/** 已知 secret 值在文本中的全部出现替换为各自掩码（架构 §8 规则二：token 响应只记 errcode）。 */
export function redactText(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const secret of [...new Set(secrets)].filter(Boolean).sort((a, b) => b.length - a.length)) {
    const param = new URLSearchParams({ v: secret });
    const encoded = param.toString().slice(2);
    const forms = new Set([secret, encoded, encoded.replaceAll('+', '%20'), encodeURIComponent(param.get('v')!)]);

    for (const form of forms) {
      result = result.replaceAll(form, () => maskSecret(secret));
    }
  }
  return result;
}

/** provider 错误消息截断（架构 §8 规则三：截断 500 字符并剥离 header 回显由调用方配合）。 */
export function truncateMessage(message: string, max = 500): string {
  return message.length <= max ? message : message.slice(0, max);
}
/** Match header, query, JSON and credential-store names using the same vocabulary. */
function isSensitiveKey(key: string): boolean {
  const name = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  return /secret|password|apikey|accesskey|privatekey|authorization|token|cookie|credential|signature|sessionid|^wewriteimg/.test(name)
    || name === 'key' || name === 'sig' || name === 'passwd';
}

const REDACTED = '[redacted]';
let knownRuntimeCredential: ((text: string) => boolean) | undefined;
export function registerCredentialDetector(detect: (text: string) => boolean) { knownRuntimeCredential = detect; }
const assignment = /\b([A-Za-z0-9_.-]+)["']?\s*[:=]\s*/g;

/** 已知值先处理。非结构化 header/错误文本截去敏感字段及后续未分帧内容，防止 Cookie 多值或嵌套对象漏出。 */
export function redactLogText(text: string, secrets: readonly string[] = []): string {
  if (knownRuntimeCredential?.(text) || /dsh-(?:owned|sector)-dpapi-v1:/i.test(text)) return REDACTED;
  // Old run messages may prefix a stage or append a retry hint to the provider's JSON.
  const start = text.search(/[[{]/);
  const end = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
  for (const offset of new Set([start, text.indexOf('{')])) {
    if (offset < 0 || end <= offset) continue;
    try {
      const parsed: unknown = JSON.parse(text.slice(offset, end + 1));
      // Parse first so escaped credential values and their echoes are compared as decoded strings.
      const known = [...secrets, ...diagnosticSecrets([parsed])];
      return redactLogText(text.slice(0, offset), known) + JSON.stringify(redactKeys(parsed, known)) +
        redactLogText(text.slice(end + 1), known);
    } catch {
      // Truncated JSON and header dumps also occur inside native error messages.
    }
  }
  const headers = [...text.matchAll(/\b(authorization|(?:set-)?cookie)\s*:\s*([^\r\n]+)/gi)]
    .map(([, key, value]) => ({ [key]: value }));
  const known = headers.length ? [...secrets, ...diagnosticSecrets(headers)] : secrets;
  const withoutUserInfo = redactText(text, known).replace(/(https?:\/\/)[^\s/?#@]+@/gi, '$1[redacted]@');
  const masked = withoutUserInfo.replace(
    /\b(?:Bearer|Basic)\s+[^\s"'<>]+|\b(?:sk-[\w-]{8,}|r8_[\w-]{8,}|AIza[\w-]{20,})/gi,
    REDACTED,
  );
  for (const match of masked.matchAll(assignment)) {
    if (isSensitiveKey(match[1])) {
      // In a truncated object the preceding free-form fields can repeat the header's value.
      const brace = masked.indexOf('{');
      if (brace >= 0 && brace < match.index) return masked.slice(0, brace) + REDACTED;
      return masked.slice(0, match.index + match[0].length) + REDACTED;
    }
  }
  return masked;
}

export function diagnosticError(error: { code: string; message: string }, context?: unknown) {
  const secrets = context === undefined ? [] : diagnosticSecrets([context]);
  return {
    code: truncateMessage(redactLogText(error.code, secrets), 100),
    message: truncateMessage(redactLogText(error.message, secrets)),
  };
}

/** 只交付日志字段的安全副本；异常也保留可诊断的名称、消息和 cause。 */
export function redactKeys<T>(value: T, secrets: readonly string[] = []): T {
  return redactValue(value, new WeakSet(), 0, secrets) as T;
}

function redactValue(value: unknown, ancestors: WeakSet<object>, depth: number, secrets: readonly string[]): unknown {
  if (typeof value === 'string') return redactLogText(value, secrets);
  if (typeof value === 'function' || typeof value === 'symbol') return REDACTED;
  if (value === null || typeof value !== 'object') return value;
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return '[binary]';
  if (depth >= 16 || ancestors.has(value)) return '[omitted]';
  ancestors.add(value);
  try {
    if (value instanceof Headers) return redactValue(Object.fromEntries(value), ancestors, depth + 1, secrets);
    const fields = Object.getOwnPropertyDescriptors(value);
    const output: Record<string, unknown> = Object.create(null);
    if (value instanceof Error) output.name = redactLogText(value.name, secrets);
    for (const [key, field] of Object.entries(fields)) {
      if (!field.enumerable && !(value instanceof Error && ['message', 'cause', 'stack'].includes(key))) continue;
      const isCredentialValue = credentialEnvelopeValue(key, fields);
      output[knownRuntimeCredential?.(key) ? REDACTED : redactText(key, secrets)] = isSensitiveKey(key) || isCredentialValue || !('value' in field)
        ? REDACTED
        : redactValue(field.value, ancestors, depth + 1, secrets);
    }
    if (Array.isArray(value)) return Array.from({length: value.length}, (_, index) => output[index]);
    return output;
  } finally {
    ancestors.delete(value);
  }
}

function credentialEnvelopeValue(key: string, fields: object): boolean {
  return key === 'value' && (Object.hasOwn(fields, 'ref') || Object.hasOwn(fields, 'source'));
}

/** A diagnostic sometimes repeats a credential in its free-form message and in request metadata. */
export function diagnosticSecrets(args: readonly unknown[]): string[] {
  const found = new Set<string>();
  const seen = new WeakSet<object>();
  function visit(value: unknown, sensitive: boolean, depth: number, key = ''): void {
    if (sensitive && typeof value === 'string' && value !== REDACTED) {
      found.add(value);
      const auth = /^(?:basic|bearer)\s+([^\s,;"']+)/i.exec(value);
      if (auth) found.add(auth[1]);
      if (/cookie/i.test(key)) {
        const pairs = value.split(';');
        for (const pair of /^set-cookie$/i.test(key) ? pairs.slice(0, 1) : pairs) {
          const separator = pair.indexOf('=');
          if (separator >= 0) found.add(pair.slice(separator + 1).trim());
        }
      }
    }
    if (!value || typeof value !== 'object' || depth >= 16 || seen.has(value)) return;
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return;
    seen.add(value);
    const fields = Object.getOwnPropertyDescriptors(value instanceof Headers ? Object.fromEntries(value) : value);
    for (const [key, field] of Object.entries(fields)) {
      if ('value' in field) visit(field.value, sensitive || isSensitiveKey(key) || credentialEnvelopeValue(key, fields), depth + 1, key);
    }
    seen.delete(value);
  }
  visit(args, false, 0);
  return [...found];
}
