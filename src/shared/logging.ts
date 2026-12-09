import { diagnosticSecrets, redactKeys, redactLogText } from './redaction';

export interface LogSink {
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}

const wrapped = new WeakSet<LogSink>();

export function createRedactingLogger(sink: LogSink): LogSink {
  if (wrapped.has(sink)) return sink;
  const write = (level: keyof LogSink, message: string, args: unknown[]) => {
    let safeMessage: string;
    let safeArgs: unknown[];
    try {
      const secrets = diagnosticSecrets(args);
      safeMessage = redactLogText(message, secrets);
      // A formatting placeholder (or a trailing header label) may pair a key with a later argument.
      const hideArgs = safeMessage !== message && (/%[sdifoOcj]/.test(message) || /[:=]\s*$/.test(message));
      safeArgs = hideArgs ? args.map(() => '[redacted]') : redactKeys(args, secrets);
    } catch {
      // A foreign logger argument may be a revoked Proxy or expose a throwing getter.
      safeMessage = '[omitted]';
      safeArgs = [];
    }
    sink[level](safeMessage, ...safeArgs);
  };
  const logger: LogSink = {
    info: (message, ...args) => write('info', message, args),
    warn: (message, ...args) => write('warn', message, args),
    error: (message, ...args) => write('error', message, args),
  };
  wrapped.add(logger);
  return logger;
}

export const safeConsole = createRedactingLogger({
  info: (message, ...args) => console.log(message, ...args),
  warn: (message, ...args) => console.warn(message, ...args),
  error: (message, ...args) => console.error(message, ...args),
});
