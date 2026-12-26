import crypto from 'crypto';
import fs from 'fs';

export const createMD5 = (path: string) => new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('md5')
    const rs = fs.createReadStream(path)
    rs.on('error', reject)
    rs.on('data', chunk => hash.update(chunk))
    rs.on('end', () => resolve(hash.digest('hex')))
});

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
