type Level = 'info' | 'warn' | 'error' | 'debug';

const isDebug = process.env.DEBUG === '1' || process.env.DEBUG?.toLowerCase() === 'true';

function write(level: Level, args: unknown[]): void {
  const prefix = `[${new Date().toISOString()}] [${level.toUpperCase()}]`;
  if (level === 'error') console.error(prefix, ...args);
  else if (level === 'warn') console.warn(prefix, ...args);
  else console.log(prefix, ...args);
}

export const logger = {
  info: (...args: unknown[]) => write('info', args),
  warn: (...args: unknown[]) => write('warn', args),
  error: (...args: unknown[]) => write('error', args),
  debug: (...args: unknown[]) => {
    if (isDebug) write('debug', args);
  },
};
