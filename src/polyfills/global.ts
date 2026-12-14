// Platform-aware global polyfill

/**
 * Load a Node built-in without any import a bundler can see.
 *
 * A bare `require('fs')` is not an option: esbuild rewrites it into a shim that
 * THROWS in the ESM output, and these calls sit in the storage polyfill Cognito
 * reaches on every signup, login and session restore, so `import { Skapi } from
 * 'skapi-js'` died on `Dynamic require of "fs" is not supported` while the CJS
 * entry worked fine.
 *
 * A static `import ... from 'node:fs'` is not an option either: the browser
 * builds mark the specifier external before any alias or resolve hook can
 * redirect it, so it survives into the bundle as an unresolvable import (ESM) or
 * an undefined global (IIFE).
 *
 * `process.getBuiltinModule` is neither. It is a plain runtime call, invisible to
 * every bundler, and it exists in Node 20.16+ / 22.3+. Older runtimes fall back to
 * `require` when there is a real one, and to null otherwise (Node 18 loading the
 * ESM entry), in which case the localStorage below keeps its values in memory for
 * the life of the process instead of in ./states/localStorage/.
 */
export function loadNodeModule(name: string): any {
    const g: any = typeof globalThis !== 'undefined' ? (globalThis as any) : undefined;
    const proc = g?.process;

    if (proc && typeof proc.getBuiltinModule === 'function') {
        try {
            return proc.getBuiltinModule(name);
        }
        catch (e) { }
    }

    try {
        // eslint-disable-next-line
        if (typeof require === 'function') {
            // eslint-disable-next-line
            return require(name);
        }
    }
    catch (e) { }

    return null;
}

let _fsMod: any;
let _pathMod: any;
const fsMod = () => (_fsMod !== undefined ? _fsMod : (_fsMod = loadNodeModule('fs')));
const pathMod = () => (_pathMod !== undefined ? _pathMod : (_pathMod = loadNodeModule('path')));

const root = typeof globalThis !== 'undefined' ? (globalThis as any) : undefined;
const win = root?.window;

function toBase64Url(input) {
    if (Buffer) {
        return Buffer.from(input).toString('base64');
    }

    let binary = '';
    const bytes = new Uint8Array(input);
    const chunk = 0x8000;

    for (let i = 0; i < bytes.length; i += chunk) {
        const slice = bytes.subarray(i, i + chunk);
        binary += String.fromCharCode.apply(null, Array.from(slice));
    }

    if (typeof btoa === 'function') {
        return btoa(binary);
    }

    throw new Error('No base64 encoder available in this environment.');
}

if (win) {
    win.global = win;
    win.global._runningInNodeJS = false;
} else if (root) {
    root.global = root;
    
    // Polyfill browser APIs for Node.js
    if (typeof root.window === 'undefined') {
        // FileReader polyfill for Node.js
        class NodeFileReader {
            result: string | ArrayBuffer | null = null;
            error: Error | null = null;
            onload: ((this: NodeFileReader, ev: any) => any) | null = null;
            onloadend: ((this: NodeFileReader, ev: any) => any) | null = null;
            onerror: ((this: NodeFileReader, ev: any) => any) | null = null;

            readAsDataURL(blob: Blob) {
                blob.arrayBuffer().then(buffer => {
                    const base64 = toBase64Url(buffer);
                    const mimeType = (blob as any).type || 'application/octet-stream';
                    this.result = `data:${mimeType};base64,${base64}`;
                    if (this.onload) this.onload({ target: this });
                    if (this.onloadend) this.onloadend({ target: this });
                }).catch(err => {
                    this.error = err;
                    if (this.onerror) this.onerror({ target: this });
                });
            }

            readAsArrayBuffer(blob: Blob) {
                blob.arrayBuffer().then(buffer => {
                    this.result = buffer;
                    if (this.onload) this.onload({ target: this });
                    if (this.onloadend) this.onloadend({ target: this });
                }).catch(err => {
                    this.error = err;
                    if (this.onerror) this.onerror({ target: this });
                });
            }

            readAsText(blob: Blob, encoding = 'utf-8') {
                blob.text().then(text => {
                    this.result = text;
                    if (this.onload) this.onload({ target: this });
                    if (this.onloadend) this.onloadend({ target: this });
                }).catch(err => {
                    this.error = err;
                    if (this.onerror) this.onerror({ target: this });
                });
            }
        }

        root.FileReader = NodeFileReader;

        // XMLHttpRequest polyfill for Node.js using node-fetch
        class NodeXMLHttpRequest {
            status: number = 0;
            statusText: string = '';
            readyState: number = 0;
            responseText: string = '';
            response: any = null;
            responseType: string = '';
            responseURL: string = '';
            timeout: number = 0;
            withCredentials: boolean = false;
            
            onload: ((this: NodeXMLHttpRequest, ev: any) => any) | null = null;
            onerror: ((this: NodeXMLHttpRequest, ev: any) => any) | null = null;
            onabort: ((this: NodeXMLHttpRequest, ev: any) => any) | null = null;
            ontimeout: ((this: NodeXMLHttpRequest, ev: any) => any) | null = null;
            onprogress: ((this: NodeXMLHttpRequest, ev: any) => any) | null = null;
            onreadystatechange: ((this: NodeXMLHttpRequest, ev: any) => any) | null = null;
            
            upload: { onprogress: ((this: NodeXMLHttpRequest, ev: any) => any) | null } = { onprogress: null };

            private _method: string = 'GET';
            private _url: string = '';
            private _headers: Record<string, string> = {};
            private _aborted: boolean = false;
            // the response's headers, kept so getResponseHeader() answers as a browser does
            // (the SDK reads Retry-After from a 429 and Content-Type from answers)
            private _responseHeaders: Headers | null = null;

            open(method: string, url: string) {
                this._method = method;
                this._url = url;
                this.readyState = 1;
            }

            setRequestHeader(name: string, value: string) {
                this._headers[name] = value;
            }

            getResponseHeader(name: string): string | null {
                return this._responseHeaders ? this._responseHeaders.get(name) : null;
            }

            getAllResponseHeaders(): string {
                if (!this._responseHeaders) return '';
                let all = '';
                this._responseHeaders.forEach((value, key) => { all += `${key}: ${value}\r\n`; });
                return all;
            }

            abort() {
                this._aborted = true;
                if (this.onabort) this.onabort({});
            }

            send(body?: any) {
                if (this._aborted) return;
                
                const fetchOptions: RequestInit = {
                    method: this._method,
                    headers: this._headers,
                };
                
                if (body && this._method !== 'GET' && this._method !== 'HEAD') {
                    fetchOptions.body = body;
                }

                fetch(this._url, fetchOptions)
                    .then(async response => {
                        if (this._aborted) return;
                        
                        this.status = response.status;
                        this.statusText = response.statusText;
                        this._responseHeaders = response.headers;
                        this.responseURL = response.url;
                        this.readyState = 4;

                        if (this.responseType === 'blob') {
                            this.response = await response.blob();
                        } else if (this.responseType === 'json') {
                            try {
                                this.response = await response.json();
                            } catch {
                                this.response = null;
                            }
                        } else if (this.responseType === 'arraybuffer') {
                            this.response = await response.arrayBuffer();
                        } else {
                            this.responseText = await response.text();
                            this.response = this.responseText;
                        }

                        if (this.onload) this.onload({});
                    })
                    .catch(error => {
                        if (this._aborted) return;
                        if (this.onerror) this.onerror(error);
                    });
            }
        }

        root.XMLHttpRequest = NodeXMLHttpRequest;

        // Where localStorage lives when fs / path cannot be loaded (see
        // loadNodeModule). Cognito writes its session through localStorage and
        // reads it straight back, so holding nothing would break every signup and
        // login; memory keeps them working until the process exits.
        const memoryLocalStorage = new Map<string, string>();

        root.window = {
            _runningInNodeJS: true,
            alert: (message: string) => console.error('[Alert]', message),
            // Node has no browser tab, so the process is the session: values live in
            // memory until it exits. The Project ID entered for the docs' placeholder
            // is kept here, so a second `new Skapi('<Project ID>')` in the same process
            // does not ask again (see utils/project_id_input.ts).
            sessionStorage: (() => {
                const store = new Map<string, string>();
                return {
                    getItem: (key: string) => (store.has(key) ? store.get(key) : null),
                    setItem: (key: string, value: string) => { store.set(key, String(value)); },
                    removeItem: (key: string) => { store.delete(key); },
                };
            })(),
            localStorage: {
                getItem: (key: string) => {
                    const fs = fsMod();
                    const path = pathMod();
                    if (!fs || !path) return memoryLocalStorage.has(key) ? memoryLocalStorage.get(key) : null;
                    // read file "{key}.skapi" in ./states/localStorage/ as string
                    try {
                        const filePath = path.resolve(process.cwd(), 'states', 'localStorage', `${key}.skapi`);
                        if (fs.existsSync(filePath)) {
                            return fs.readFileSync(filePath, 'utf8');
                        }
                        return null;
                    } catch (e) {
                        return null;
                    }
                },
                setItem: (key: string, value: string) => {
                    const fs = fsMod();
                    const path = pathMod();
                    if (!fs || !path) { memoryLocalStorage.set(key, String(value)); return; }
                    // write file "{key}.skapi" in ./states/localStorage/ with value as content
                    try {
                        const dirPath = path.resolve(process.cwd(), 'states', 'localStorage');
                        if (!fs.existsSync(dirPath)) {
                            fs.mkdirSync(dirPath, { recursive: true });
                        }
                        const filePath = path.resolve(dirPath, `${key}.skapi`);
                        fs.writeFileSync(filePath, value, 'utf8');
                    } catch (e) {
                        // ignore write errors
                    }
                },
                removeItem: (key: string) => {
                    const fs = fsMod();
                    const path = pathMod();
                    if (!fs || !path) { memoryLocalStorage.delete(key); return; }
                    try {
                        const filePath = path.resolve(process.cwd(), 'states', 'localStorage', `${key}.skapi`);
                        if (fs.existsSync(filePath)) {
                            fs.unlinkSync(filePath);
                        }
                    } catch (e) {
                        // ignore delete errors
                    }
                },
            },
            location: { 
                href: '', 
                origin: '', 
                hostname: '', 
                protocol: '', 
                replace: (url: string) => {} 
            },
            navigator: { 
                userAgent: `nodejs/${root?.process?.versions?.node || 'unknown'}`,
                mediaDevices: {
                    getUserMedia: async (constraints: any) => {
                        throw new Error('getUserMedia is not supported in Node.js environment.');
                    }
                }
            },
            addEventListener: () => {},
            removeEventListener: () => {}
        };
    }
}