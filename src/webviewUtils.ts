/**
 * Whether a link sent by a webview may be opened outside VS Code. Only https
 * links: `command:`, `file:` or `vscode:` URIs would act inside the editor.
 */
export function isHttpsUrl(url: unknown): url is string {
    return typeof url === 'string' && /^https:\/\//.test(url);
}

/** Generates a random 32-character nonce for webview Content-Security-Policy headers. */
export function getNonce(): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    return Array.from({ length: 32 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}
