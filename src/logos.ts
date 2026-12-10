import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { RunResult, execLatexForge } from './cliRunner';

// Institution logo catalogue, read through the CLI (`latex-forge logo ... --json`)
// so that downloading, caching and searching stay in one place.

/** Where people ask for their institution to be added to the catalogue. */
export const LOGO_REQUEST_URL =
    'https://github.com/thmsgo18/latex-forge-gallery/issues/new?template=logo-request.yml';

/** Formats every LaTeX engine can include (mirrors latex_forge/logos.py). */
export const LOGO_EXTENSIONS = ['pdf', 'png', 'jpg', 'jpeg'];

export interface CatalogueLogo {
    variant: 'color' | 'black' | 'white';
    default: boolean;
    format: string;
    /** https URL of the file (or a file URI for a local catalogue). */
    url: string;
}

export interface CatalogueComponent {
    id: string;
    /** `<institution>/<component>`, as `latex-forge logo add` expects it. */
    ref: string;
    name: string;
    type: string;
    aliases: string[];
    logos: CatalogueLogo[];
}

export interface CatalogueInstitution {
    id: string;
    ref: string;
    name: string;
    short_name: string;
    type: string;
    country: string;
    city: string;
    region: string;
    website: string;
    aliases: string[];
    logos: CatalogueLogo[];
    components: CatalogueComponent[];
}

export type CatalogueResult =
    | { ok: true; institutions: CatalogueInstitution[] }
    | { ok: false; error: string };

/** Runs `latex-forge logo list --json`. */
export async function loadCatalogue(): Promise<CatalogueResult> {
    return parseCatalogueOutput(await execLatexForge(['logo', 'list', '--json']));
}

/** Turns the output of `latex-forge logo list --json` into a catalogue or an error message. */
export function parseCatalogueOutput(result: RunResult): CatalogueResult {
    if (result.exitCode !== 0) {
        const unknownCommand = /invalid choice: 'logo'/.test(result.stderr);
        return {
            ok: false,
            error: unknownCommand
                ? 'This LaTeX Forge CLI is too old to know institution logos: update it (LaTeX Forge: Check for CLI Update).'
                : (result.stderr.trim().split('\n').pop() || 'The logo catalogue could not be loaded.'),
        };
    }
    try {
        const data = JSON.parse(result.stdout) as { institutions: CatalogueInstitution[] };
        return { ok: true, institutions: data.institutions ?? [] };
    } catch {
        return { ok: false, error: 'Unexpected output from `latex-forge logo list --json`.' };
    }
}

/**
 * Runs `latex-forge logo update`, which downloads the catalogue index again.
 * Returns whether it worked; when offline, the CLI keeps its cached index.
 */
export async function updateCatalogueIndex(log?: (text: string) => void): Promise<boolean> {
    const result = await execLatexForge(['logo', 'update']);
    log?.(result.stdout + result.stderr);
    return result.exitCode === 0;
}

export interface CatalogueSource {
    load: () => Promise<CatalogueResult>;
    update: () => Promise<boolean>;
}

/**
 * Shows the cached catalogue at once, then downloads the index again and shows
 * the catalogue a second time only if it changed. The CLI keeps the index for
 * 24 hours, so without the second step a panel misses the institutions added
 * to the catalogue since; with it, the panel still opens without waiting for
 * the network.
 */
export async function loadCatalogueThenRefresh(
    show: (result: CatalogueResult) => void,
    source: CatalogueSource = { load: loadCatalogue, update: () => updateCatalogueIndex() }
): Promise<void> {
    const cached = await source.load();
    show(cached);
    if (!(await source.update())) {
        return;
    }
    const fresh = await source.load();
    if (fresh.ok && JSON.stringify(fresh) !== JSON.stringify(cached)) {
        show(fresh);
    }
}

/** Lowercase, accents stripped, punctuation collapsed — same rule as the CLI. */
export function normalizeName(text: string): string {
    return text
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

/** The institution whose name, short name, id or alias is exactly *name*, if only one. */
export function matchInstitution(
    institutions: CatalogueInstitution[], name: string
): CatalogueInstitution | undefined {
    const wanted = normalizeName(name);
    if (!wanted) { return undefined; }
    const found = institutions.filter((inst) =>
        [inst.name, inst.short_name, inst.id, ...inst.aliases]
            .filter(Boolean)
            .some((key) => normalizeName(key) === wanted)
    );
    return found.length === 1 ? found[0] : undefined;
}

/** The component of *institution* whose name, id or alias is exactly *name*, if only one. */
export function matchComponent(
    institution: CatalogueInstitution, name: string
): CatalogueComponent | undefined {
    const wanted = normalizeName(name);
    if (!wanted) { return undefined; }
    const found = institution.components.filter((comp) =>
        [comp.name, comp.id, ...comp.aliases].some((key) => normalizeName(key) === wanted)
    );
    return found.length === 1 ? found[0] : undefined;
}

// ── The user's own logos ─────────────────────────────────────────────────

/** Default folder of the user's own logos (mirrors latex_forge/logos.py). */
export function defaultCustomLogosDir(): string {
    return path.join(os.homedir(), '.latex-forge', 'logos', 'custom');
}

/** The folder a profile's `custom_logos_dir` points at, `~` expanded. */
export function resolveCustomLogosDir(configured: string | undefined): string {
    const value = (configured ?? '').trim();
    if (!value) { return defaultCustomLogosDir(); }
    if (value === '~' || value.startsWith('~/') || value.startsWith('~\\')) {
        return path.join(os.homedir(), value.slice(1));
    }
    return value;
}

export interface CustomLogo {
    name: string;
    path: string;
    /** data: URI for PNG/JPG thumbnails; undefined for PDFs. */
    thumbnail?: string;
}

const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;

/** Image files directly inside *dir*, sorted by name, with thumbnails. */
export function listCustomLogos(dir: string): CustomLogo[] {
    let names: string[];
    try {
        names = fs.readdirSync(dir);
    } catch {
        return [];
    }
    return names
        .filter((name) => !name.startsWith('.'))
        .filter((name) => LOGO_EXTENSIONS.includes(path.extname(name).slice(1).toLowerCase()))
        .filter((name) => {
            try { return fs.statSync(path.join(dir, name)).isFile(); } catch { return false; }
        })
        .sort()
        .map((name) => {
            const file = path.join(dir, name);
            const ext = path.extname(name).slice(1).toLowerCase();
            let thumbnail: string | undefined;
            if (ext !== 'pdf') {
                try {
                    if (fs.statSync(file).size <= MAX_THUMBNAIL_BYTES) {
                        const mime = ext === 'png' ? 'image/png' : 'image/jpeg';
                        thumbnail = `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
                    }
                } catch {
                    // No thumbnail: the name is still listed.
                }
            }
            return { name, path: file, thumbnail };
        });
}

/** Copies *sources* into *dir*; returns the names copied and the reasons others weren't. */
export function addCustomLogos(dir: string, sources: string[]): { added: string[]; skipped: string[] } {
    fs.mkdirSync(dir, { recursive: true });
    const added: string[] = [];
    const skipped: string[] = [];
    for (const source of sources) {
        const name = path.basename(source);
        const ext = path.extname(name).slice(1).toLowerCase();
        if (!LOGO_EXTENSIONS.includes(ext)) {
            skipped.push(`${name}: use PDF, PNG or JPG (convert an SVG to PDF first)`);
            continue;
        }
        const target = path.join(dir, name);
        if (fs.existsSync(target)) {
            skipped.push(`${name}: a logo with that name already exists`);
            continue;
        }
        fs.copyFileSync(source, target);
        added.push(name);
    }
    return { added, skipped };
}
