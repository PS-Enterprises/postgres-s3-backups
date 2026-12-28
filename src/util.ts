import crypto from 'crypto';

/** Base64 encoded MD5 digest, as used by the Content-MD5 header. */
export const createMD5 = (data: Uint8Array) => crypto.createHash('md5').update(data).digest('base64');

/**
 * Splits a string into arguments using POSIX shell quoting rules (single quotes,
 * double quotes and backslashes), without any variable, command or glob expansion.
 */
export const splitArgs = (input: string): string[] => {
    const args: string[] = [];
    let current: string | undefined;
    let quote = '';

    for (let i = 0; i < input.length; i++) {
        const char = input[i];

        if (quote === "'") {
            if (char === quote) quote = '';
            else current += char;
        } else if (char === '\\' && i + 1 < input.length && (!quote || '"\\$`'.includes(input[i + 1]))) {
            current = (current ?? '') + input[++i];
        } else if (quote) {
            if (char === quote) quote = '';
            else current += char;
        } else if (char === '"' || char === "'") {
            quote = char;
            current ??= '';
        } else if (/\s/.test(char)) {
            if (current !== undefined) args.push(current);
            current = undefined;
        } else {
            current = (current ?? '') + char;
        }
    }

    if (quote) throw new Error(`Unterminated ${quote} in BACKUP_OPTIONS`);
    if (current !== undefined) args.push(current);

    return args;
};
