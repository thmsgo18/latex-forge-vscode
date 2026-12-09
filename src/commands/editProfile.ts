import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as TOML from '@iarna/toml';
import * as vscode from 'vscode';
import {
    LOGO_REQUEST_URL,
    addCustomLogos,
    defaultCustomLogosDir,
    listCustomLogos,
    loadCatalogue,
    resolveCustomLogosDir,
} from '../logos';
import { getNonce } from '../webviewUtils';

// Schema (mirrors latex_forge/profile.py)

interface ProfileField {
    key: string;
    label: string;
    section: string;
    type?: 'email' | 'tel' | 'url' | 'text';
    /**
     * How the field is shown: a plain input (default), a hidden value set by
     * the logo pickers, or a custom control rendered by the Logos section.
     */
    control?: 'input' | 'hidden' | 'custom';
}

const PROFILE_SCHEMA: ProfileField[] = [
    { key: 'first_name',  label: 'First name',           section: 'identity' },
    { key: 'last_name',   label: 'Last name',            section: 'identity' },
    { key: 'email',       label: 'Email',                section: 'identity', type: 'email' },
    { key: 'phone',       label: 'Phone',                section: 'identity', type: 'tel' },
    { key: 'website',     label: 'Website',              section: 'identity', type: 'url' },
    { key: 'github',      label: 'GitHub username',      section: 'online' },
    { key: 'linkedin',    label: 'LinkedIn username',    section: 'online' },
    { key: 'university',  label: 'University',           section: 'academic' },
    { key: 'faculty',     label: 'Faculty / UFR',        section: 'academic' },
    { key: 'program',     label: 'Program / Formation',  section: 'academic' },
    { key: 'supervisor',  label: 'Supervisor',           section: 'academic' },
    { key: 'company',     label: 'Company',              section: 'professional' },
    { key: 'department',  label: 'Department / Service', section: 'professional' },
    { key: 'job_title',   label: 'Job title',            section: 'professional' },
    { key: 'university_id',    label: 'University logo (catalogue id)', section: 'logos', control: 'hidden' },
    { key: 'faculty_id',       label: 'Faculty logo (catalogue id)',    section: 'logos', control: 'hidden' },
    { key: 'custom_logos_dir', label: 'Custom logos folder',            section: 'logos', control: 'custom' },
    { key: 'company_logo',     label: 'Main custom logo (file name)',   section: 'logos', control: 'custom' },
];

const SECTION_HEADERS: Record<string, string> = {
    identity:     'Identity',
    online:       'Online profiles',
    academic:     'Academic',
    professional: 'Professional',
    logos:        'Logos',
};

// File helpers

const PROFILE_PATH = path.join(os.homedir(), '.latex-forge', 'profile.toml');

function loadProfile(): Record<string, string> {
    try {
        const content = fs.readFileSync(PROFILE_PATH, 'utf8');
        const parsed = TOML.parse(content);
        const result: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === 'string') {
                result[k] = v;
            }
        }
        return result;
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            return {};
        }
        throw err;
    }
}

function tomlString(value: string): string {
    return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * Writes the profile. Keys this extension doesn't know (written by a newer
 * CLI) are kept in a trailing section instead of being dropped.
 */
function saveProfile(values: Record<string, string>): void {
    const dir = path.dirname(PROFILE_PATH);
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }

    const merged = { ...loadProfileSafe(), ...values };
    const lines: string[] = [];
    let currentSection: string | null = null;

    for (const { key, section } of PROFILE_SCHEMA) {
        if (section !== currentSection) {
            if (lines.length > 0) {
                lines.push('');
            }
            lines.push(`# ${SECTION_HEADERS[section]}`);
            currentSection = section;
        }
        lines.push(`${key} = ${tomlString(merged[key] ?? '')}`);
    }

    const known = new Set(PROFILE_SCHEMA.map((f) => f.key));
    const extra = Object.entries(merged).filter(([k]) => !known.has(k) && /^[A-Za-z0-9_-]+$/.test(k));
    if (extra.length > 0) {
        lines.push('', '# Other');
        for (const [key, value] of extra) {
            lines.push(`${key} = ${tomlString(value)}`);
        }
    }

    fs.writeFileSync(PROFILE_PATH, lines.join('\n') + '\n', 'utf8');
}

function loadProfileSafe(): Record<string, string> {
    try {
        return loadProfile();
    } catch {
        return {};
    }
}

/** The saved profile, or an empty one if it can't be read. */
export function readProfile(): Record<string, string> {
    return loadProfileSafe();
}

function clearProfile(): void {
    try {
        fs.unlinkSync(PROFILE_PATH);
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw err;
        }
    }
}

// Webview HTML

function escapeAttr(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function buildField({ key, label, type }: ProfileField): string {
    const datalist = key === 'university' || key === 'faculty' ? ` list="${key}-options"` : '';
    const extra = key === 'university' || key === 'faculty'
        ? `
        <div class="logo-help">
            <div class="logo-row" id="${key}-logos"></div>
            <div class="hint" id="${key}-hint"></div>
        </div>
        <datalist id="${key}-options"></datalist>`
        : '';
    return `
        <div class="field">
            <label for="${key}">${label}</label>
            <input id="${key}" name="${key}" type="${type ?? 'text'}"${datalist}
                   autocomplete="off" spellcheck="false" />
        </div>${extra}`;
}

function buildLogosSection(): string {
    const hidden = PROFILE_SCHEMA
        .filter((f) => f.control === 'hidden')
        .map((f) => `<input type="hidden" id="${f.key}" name="${f.key}" />`)
        .join('');
    return `
        <section>
            <h2>${SECTION_HEADERS.logos}</h2>
            <p class="section-intro">
                Copied into <code>assets/logos/</code> of every new project: the logos of the
                university and faculty chosen above, plus your own logos below (a company,
                a lab, an association...).
            </p>
            ${hidden}
            <div class="field">
                <label>Institution logos</label>
                <div>
                    <div class="inline">
                        <button type="button" id="btn-browse-logos" class="btn-secondary">Browse logo gallery…</button>
                    </div>
                    <span class="hint">Every university, faculty and IUT of the catalogue, with their logos.</span>
                </div>
            </div>
            <div class="field">
                <label for="custom_logos_dir">Your logos folder</label>
                <div class="inline">
                    <input id="custom_logos_dir" name="custom_logos_dir" type="text"
                           placeholder="${escapeAttr(defaultCustomLogosDir())}"
                           autocomplete="off" spellcheck="false" />
                    <button type="button" id="btn-pick-folder" class="btn-secondary">Browse…</button>
                </div>
            </div>
            <div class="field">
                <label>Your logos</label>
                <div>
                    <div class="logo-row" id="custom-logos"></div>
                    <div class="inline">
                        <button type="button" id="btn-add-logos" class="btn-secondary">Add logos…</button>
                        <button type="button" id="btn-open-folder" class="btn-secondary">Open folder</button>
                    </div>
                </div>
            </div>
            <div class="field">
                <label for="company_logo">Main logo (<code>\\companylogo</code>)</label>
                <select id="company_logo" name="company_logo"></select>
            </div>
        </section>`;
}

function buildSections(): string {
    const sections = [...new Set(PROFILE_SCHEMA.map((f) => f.section))];
    return sections.map((section) => {
        if (section === 'logos') {
            return buildLogosSection();
        }
        const fields = PROFILE_SCHEMA.filter((f) => f.section === section);
        return `
        <section>
            <h2>${SECTION_HEADERS[section]}</h2>
            ${fields.map(buildField).join('')}
        </section>`;
    }).join('');
}

/** The profile form's HTML (exported for tests). */
export function renderProfileHtml(nonce: string): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy"
          content="default-src 'none'; img-src https: data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Edit Profile</title>
    <style nonce="${nonce}">
        *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

        body {
            font-family: var(--vscode-font-family);
            font-size: var(--vscode-font-size);
            color: var(--vscode-foreground);
            background: var(--vscode-editor-background);
            padding: 24px 28px 40px;
            max-width: 720px;
        }

        h1 {
            font-size: 1.25em;
            font-weight: 600;
            color: var(--vscode-foreground);
            margin-bottom: 6px;
        }
        .subtitle {
            font-size: 0.85em;
            color: var(--vscode-descriptionForeground);
            margin-bottom: 28px;
        }

        section {
            margin-bottom: 28px;
        }
        h2 {
            font-size: 0.78em;
            font-weight: 600;
            text-transform: uppercase;
            letter-spacing: 0.06em;
            color: var(--vscode-descriptionForeground);
            border-bottom: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.1));
            padding-bottom: 6px;
            margin-bottom: 14px;
        }
        .section-intro {
            font-size: 0.85em;
            color: var(--vscode-descriptionForeground);
            margin-bottom: 14px;
            line-height: 1.45;
        }

        .field, .logo-help {
            display: grid;
            grid-template-columns: 180px 1fr;
            align-items: center;
            gap: 8px 16px;
            margin-bottom: 10px;
        }
        .logo-help > * { grid-column: 2; }
        .logo-help:empty, .logo-help:has(.logo-row:empty):has(.hint:empty) { display: none; }
        label {
            font-size: 0.9em;
            color: var(--vscode-foreground);
            white-space: nowrap;
        }
        input, select {
            width: 100%;
            padding: 5px 8px;
            background: var(--vscode-input-background);
            color: var(--vscode-input-foreground);
            border: 1px solid var(--vscode-input-border, transparent);
            border-radius: 2px;
            font-family: var(--vscode-font-family);
            font-size: var(--vscode-font-size);
            outline: none;
        }
        input:focus, select:focus {
            border-color: var(--vscode-focusBorder);
        }
        input::placeholder {
            color: var(--vscode-input-placeholderForeground);
        }
        code {
            font-family: var(--vscode-editor-font-family);
            font-size: 0.95em;
        }

        .inline {
            display: flex;
            gap: 8px;
            align-items: center;
            flex-wrap: wrap;
        }
        .inline input { flex: 1; }

        .logo-row {
            display: flex;
            gap: 10px;
            flex-wrap: wrap;
        }
        .logo-row:not(:empty) { margin-bottom: 6px; }
        .logo-card {
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 4px;
            font-size: 0.78em;
            color: var(--vscode-descriptionForeground);
        }
        .logo-card .tile {
            height: 56px;
            min-width: 72px;
            max-width: 190px;
            padding: 6px 8px;
            background: #ffffff;
            border-radius: 3px;
            display: flex;
            align-items: center;
            justify-content: center;
        }
        .logo-card .tile.dark { background: #1e1e1e; }
        .logo-card img { max-height: 44px; max-width: 174px; }
        .logo-card .pdf {
            color: #444;
            font-weight: 600;
            font-size: 1.1em;
        }
        .logo-card .remove {
            background: none;
            color: var(--vscode-textLink-foreground);
            padding: 0;
            font-size: 1em;
        }
        .hint {
            font-size: 0.82em;
            color: var(--vscode-descriptionForeground);
            line-height: 1.4;
        }
        .hint a, .link {
            color: var(--vscode-textLink-foreground);
            cursor: pointer;
            text-decoration: underline;
            background: none;
            padding: 0;
        }

        .actions {
            display: flex;
            gap: 10px;
            align-items: center;
            margin-top: 8px;
            flex-wrap: wrap;
        }
        button {
            padding: 6px 18px;
            border: none;
            border-radius: 2px;
            font-family: var(--vscode-font-family);
            font-size: var(--vscode-font-size);
            cursor: pointer;
        }
        .btn-primary {
            background: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
        }
        .btn-primary:hover {
            background: var(--vscode-button-hoverBackground);
        }
        .btn-secondary {
            background: var(--vscode-button-secondaryBackground);
            color: var(--vscode-button-secondaryForeground);
        }
        .btn-secondary:hover {
            background: var(--vscode-button-secondaryHoverBackground);
        }

        #status {
            font-size: 0.85em;
            padding: 4px 10px;
            border-radius: 2px;
            display: none;
        }
        #status.success {
            display: inline-block;
            color: var(--vscode-testing-iconPassed, #3fb950);
            background: transparent;
        }
        #status.error {
            display: inline-block;
            color: var(--vscode-errorForeground);
            background: transparent;
        }
    </style>
</head>
<body>
    <h1>Edit Profile</h1>
    <p class="subtitle">Saved values are automatically applied when you create a new project.</p>

    <form id="profile-form">
        ${buildSections()}
        <div class="actions">
            <button type="submit" class="btn-primary">Save Profile</button>
            <button type="button" id="btn-clear" class="btn-secondary">Clear Profile</button>
            <span id="status"></span>
        </div>
    </form>

    <script nonce="${nonce}">
        const vscode = acquireVsCodeApi();
        const form   = document.getElementById('profile-form');
        const status = document.getElementById('status');
        const fields = ${JSON.stringify(PROFILE_SCHEMA.map((f) => f.key))};
        const $ = (id) => document.getElementById(id);

        // Logo catalogue state: null until loaded, then the list of institutions.
        let institutions = null;
        let catalogueError = '';

        function setStatus(msg, type) {
            status.textContent = msg;
            status.className = type;
            clearTimeout(status._timer);
            status._timer = setTimeout(() => { status.className = ''; status.textContent = ''; }, 3000);
        }

        // Same matching rule as the CLI: case, accents and punctuation ignored.
        function normalize(text) {
            return (text || '').normalize('NFKD').replace(/[\\u0300-\\u036f]/g, '')
                .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        }
        function uniqueMatch(items, keysOf, name) {
            const wanted = normalize(name);
            if (!wanted) { return undefined; }
            const found = items.filter((item) => keysOf(item).filter(Boolean).some((k) => normalize(k) === wanted));
            return found.length === 1 ? found[0] : undefined;
        }
        const institutionKeys = (i) => [i.name, i.short_name, i.id, ...(i.aliases || [])];
        const componentKeys = (c) => [c.name, c.id, ...(c.aliases || [])];

        function currentInstitution() {
            if (!institutions) { return undefined; }
            return institutions.find((i) => i.id === $('university_id').value);
        }

        function logoCard(src, caption, { dark = false, pdf = false } = {}) {
            const card = document.createElement('div');
            card.className = 'logo-card';
            const tile = document.createElement('div');
            tile.className = 'tile' + (dark ? ' dark' : '');
            if (pdf) {
                const label = document.createElement('span');
                label.className = 'pdf';
                label.textContent = 'PDF';
                tile.appendChild(label);
            } else {
                const img = document.createElement('img');
                img.src = src;
                img.alt = caption;
                tile.appendChild(img);
            }
            const text = document.createElement('span');
            text.textContent = caption;
            card.append(tile, text);
            return card;
        }

        function showLogos(rowId, logos) {
            const row = $(rowId);
            row.replaceChildren(...(logos || []).map((logo) => logoCard(
                logo.url,
                logo.variant + (logo.default ? ' · default' : ''),
                { dark: logo.variant === 'white', pdf: logo.format === 'pdf' }
            )));
        }

        function setHint(id, parts) {
            // parts: strings, or { link, action } objects rendered as clickable text.
            const hint = $(id);
            hint.replaceChildren(...parts.map((part) => {
                if (typeof part === 'string') { return document.createTextNode(part); }
                const a = document.createElement('a');
                a.textContent = part.link;
                a.addEventListener('click', () => vscode.postMessage({ type: part.action }));
                return a;
            }));
        }

        function fillOptions(listId, entries) {
            $(listId).replaceChildren(...entries.map(([value, label]) => {
                const option = document.createElement('option');
                option.value = value;
                if (label) { option.label = label; }
                return option;
            }));
        }

        function renderUniversityOptions() {
            const entries = [];
            for (const inst of institutions || []) {
                entries.push([inst.name, [inst.short_name, inst.city].filter(Boolean).join(' · ')]);
                for (const alias of inst.aliases || []) {
                    entries.push([alias, '→ ' + inst.name]);
                }
            }
            fillOptions('university-options', entries);
        }

        // fromUser: the field was edited, so the typed name decides (and a
        // different institution forgets the previous faculty). Otherwise the
        // saved id wins, as in the CLI.
        function resolveUniversity(fromUser) {
            const input = $('university');
            const idField = $('university_id');
            if (!institutions) {
                showLogos('university-logos', []);
                setHint('university-hint', catalogueError
                    ? ['Logo catalogue unavailable: ' + catalogueError]
                    : ['Loading the logo catalogue…']);
                return;
            }
            let inst = fromUser ? undefined : institutions.find((i) => i.id === idField.value);
            inst = inst || uniqueMatch(institutions, institutionKeys, input.value);
            if (inst) {
                if (normalize(input.value) !== normalize(inst.name) && fromUser) {
                    input.value = inst.name;  // an alias was picked: show the official name
                }
                if (idField.value !== inst.id) {
                    idField.value = inst.id;
                    if (fromUser) { $('faculty_id').value = ''; }
                }
                showLogos('university-logos', inst.logos);
                setHint('university-hint', ['Added to every new project.']);
            } else {
                idField.value = '';
                showLogos('university-logos', []);
                setHint('university-hint', input.value.trim()
                    ? ['Not in the logo catalogue yet. ', { link: 'Browse the logo gallery', action: 'browseLogos' },
                       ' or ', { link: 'ask for it to be added', action: 'requestLogo' }, '.']
                    : ['Type to search, or ', { link: 'browse the logo gallery', action: 'browseLogos' }, '.']);
            }
            fillOptions('faculty-options', (inst ? inst.components : []).map((c) => [c.name, c.type.toUpperCase()]));
            resolveFaculty(false);
        }

        function resolveFaculty(fromUser) {
            const input = $('faculty');
            const idField = $('faculty_id');
            const inst = currentInstitution();
            if (!inst) {
                idField.value = institutions ? '' : idField.value;
                showLogos('faculty-logos', []);
                setHint('faculty-hint', []);
                return;
            }
            let comp = fromUser ? undefined : inst.components.find((c) => c.id === idField.value);
            comp = comp || uniqueMatch(inst.components, componentKeys, input.value);
            if (comp) {
                if (fromUser && normalize(input.value) !== normalize(comp.name)) { input.value = comp.name; }
                idField.value = comp.id;
                showLogos('faculty-logos', comp.logos);
                setHint('faculty-hint', comp.logos.length ? [] : ['No logo of its own: the university logo is used.']);
            } else {
                idField.value = '';
                showLogos('faculty-logos', []);
                setHint('faculty-hint', input.value.trim() && inst.components.length
                    ? ['Not a component of ' + inst.name + ' in the catalogue: no faculty logo.']
                    : []);
            }
        }

        function renderCustomLogos(logos) {
            const row = $('custom-logos');
            row.replaceChildren(...logos.map((logo) => {
                const card = logoCard(logo.thumbnail || '', logo.name, { pdf: !logo.thumbnail });
                const remove = document.createElement('button');
                remove.type = 'button';
                remove.className = 'remove';
                remove.textContent = 'Remove';
                remove.addEventListener('click', () =>
                    vscode.postMessage({ type: 'removeLogo', dir: $('custom_logos_dir').value, name: logo.name }));
                card.appendChild(remove);
                return card;
            }));
            if (!logos.length) {
                const empty = document.createElement('span');
                empty.className = 'hint';
                empty.textContent = 'None yet.';
                row.appendChild(empty);
            }
            const select = $('company_logo');
            const keep = select.dataset.value || select.value;
            const options = [['', logos.length === 1 ? 'Automatic: ' + logos[0].name : 'Automatic (only when there is a single logo)']]
                .concat(logos.map((l) => [l.name, l.name]));
            select.replaceChildren(...options.map(([value, text]) => {
                const option = document.createElement('option');
                option.value = value;
                option.textContent = text;
                return option;
            }));
            select.value = logos.some((l) => l.name === keep) ? keep : '';
        }

        function refreshCustom() {
            vscode.postMessage({ type: 'refreshCustom', dir: $('custom_logos_dir').value });
        }

        window.addEventListener('message', (event) => {
            const msg = event.data;
            if (msg.type === 'loaded') {
                for (const key of fields) {
                    const el = $(key);
                    if (el) { el.value = msg.values[key] ?? ''; }
                }
                $('company_logo').dataset.value = msg.values.company_logo ?? '';
                resolveUniversity(false);
                refreshCustom();
            } else if (msg.type === 'catalogue') {
                institutions = msg.institutions;
                renderUniversityOptions();
                resolveUniversity(false);
            } else if (msg.type === 'catalogueError') {
                catalogueError = msg.message;
                resolveUniversity(false);
            } else if (msg.type === 'customLogos') {
                renderCustomLogos(msg.logos);
            } else if (msg.type === 'folderPicked') {
                $('custom_logos_dir').value = msg.path;
                refreshCustom();
            } else if (msg.type === 'institutionChosen') {
                // Chosen (and already saved) in the logo gallery: show it here
                // too, so saving this form later keeps it.
                for (const key of ['university', 'university_id', 'faculty', 'faculty_id']) {
                    $(key).value = msg.values[key] ?? '';
                }
                dirty.university = false;
                dirty.faculty = false;
                resolveUniversity(false);
                setStatus('✓ Chosen in the logo gallery', 'success');
            } else if (msg.type === 'saved') {
                setStatus('✓ Profile saved', 'success');
            } else if (msg.type === 'cleared') {
                for (const key of fields) {
                    const el = $(key);
                    if (el) { el.value = ''; }
                }
                $('company_logo').dataset.value = '';
                resolveUniversity(true);
                refreshCustom();
                setStatus('✓ Profile cleared', 'success');
            } else if (msg.type === 'error') {
                setStatus('✗ ' + msg.message, 'error');
            }
        });

        // A field edited but not yet "changed" (Enter pressed to save) is
        // resolved on submit; untouched fields keep their saved ids.
        const dirty = { university: false, faculty: false };
        $('university').addEventListener('input', () => { dirty.university = true; });
        $('faculty').addEventListener('input', () => { dirty.faculty = true; });
        $('university').addEventListener('change', () => { dirty.university = false; resolveUniversity(true); });
        $('faculty').addEventListener('change', () => { dirty.faculty = false; resolveFaculty(true); });
        $('custom_logos_dir').addEventListener('change', refreshCustom);
        $('company_logo').addEventListener('change', () => { $('company_logo').dataset.value = $('company_logo').value; });
        $('btn-pick-folder').addEventListener('click', () => vscode.postMessage({ type: 'pickFolder' }));
        $('btn-add-logos').addEventListener('click', () =>
            vscode.postMessage({ type: 'addLogos', dir: $('custom_logos_dir').value }));
        $('btn-open-folder').addEventListener('click', () =>
            vscode.postMessage({ type: 'openFolder', dir: $('custom_logos_dir').value }));
        $('btn-browse-logos').addEventListener('click', () => vscode.postMessage({ type: 'browseLogos' }));

        form.addEventListener('submit', (e) => {
            e.preventDefault();
            if (dirty.university) { dirty.university = false; resolveUniversity(true); }
            if (dirty.faculty) { dirty.faculty = false; resolveFaculty(true); }
            const values = {};
            for (const key of fields) {
                const el = $(key);
                values[key] = el ? el.value.trim() : '';
            }
            vscode.postMessage({ type: 'save', values });
        });

        document.getElementById('btn-clear').addEventListener('click', () => {
            vscode.postMessage({ type: 'clear' });
        });

        vscode.postMessage({ type: 'ready' });
    </script>
</body>
</html>`;
}

// Command

let panel: vscode.WebviewPanel | undefined;

interface WebviewMessage {
    type: string;
    values?: Record<string, string>;
    dir?: string;
    name?: string;
}

/**
 * After the logo gallery saved a university or faculty in the profile, shows
 * it in the Edit Profile form if it is open, so saving the form keeps it.
 */
export function showInstitutionInProfile(): void {
    if (!panel) {
        return;
    }
    const saved = loadProfileSafe();
    const values: Record<string, string> = {};
    for (const key of ['university', 'university_id', 'faculty', 'faculty_id']) {
        values[key] = saved[key] ?? '';
    }
    void panel.webview.postMessage({ type: 'institutionChosen', values });
}

export function editProfileCommand(): void {
    // Reuse panel if already open
    if (panel) {
        panel.reveal(vscode.ViewColumn.One);
        return;
    }

    panel = vscode.window.createWebviewPanel(
        'latexForgeProfile',
        'LaTeX Forge: Edit Profile',
        vscode.ViewColumn.One,
        { enableScripts: true, retainContextWhenHidden: true }
    );

    const nonce = getNonce();
    panel.webview.html = renderProfileHtml(nonce);
    const post = (message: unknown) => { void panel?.webview.postMessage(message); };

    const sendCustomLogos = (dir: string | undefined) => {
        const folder = resolveCustomLogosDir(dir);
        post({
            type: 'customLogos',
            logos: listCustomLogos(folder).map(({ name, thumbnail }) => ({ name, thumbnail })),
        });
    };

    const sendCatalogue = async () => {
        const result = await loadCatalogue();
        post(result.ok
            ? { type: 'catalogue', institutions: result.institutions }
            : { type: 'catalogueError', message: result.error });
    };

    panel.webview.onDidReceiveMessage(async (msg: WebviewMessage) => {
        try {
            switch (msg.type) {
                case 'ready':
                    post({ type: 'loaded', values: loadProfile() });
                    void sendCatalogue();
                    break;
                case 'save':
                    saveProfile(msg.values ?? {});
                    post({ type: 'saved' });
                    break;
                case 'clear':
                    clearProfile();
                    post({ type: 'cleared' });
                    break;
                case 'refreshCustom':
                    sendCustomLogos(msg.dir);
                    break;
                case 'pickFolder': {
                    const picked = await vscode.window.showOpenDialog({
                        canSelectFolders: true,
                        canSelectFiles: false,
                        openLabel: 'Use this folder',
                        title: 'Folder of your own logos',
                    });
                    if (picked?.[0]) {
                        post({ type: 'folderPicked', path: picked[0].fsPath });
                    }
                    break;
                }
                case 'addLogos': {
                    const files = await vscode.window.showOpenDialog({
                        canSelectMany: true,
                        openLabel: 'Add logos',
                        title: 'Add logos (PDF, PNG or JPG)',
                        filters: { 'Logos': ['pdf', 'png', 'jpg', 'jpeg'] },
                    });
                    if (files?.length) {
                        const folder = resolveCustomLogosDir(msg.dir);
                        const { skipped } = addCustomLogos(folder, files.map((f) => f.fsPath));
                        if (skipped.length) {
                            void vscode.window.showWarningMessage(`Some logos were not added: ${skipped.join('; ')}`);
                        }
                        sendCustomLogos(msg.dir);
                    }
                    break;
                }
                case 'removeLogo': {
                    if (!msg.name || /[\\/]/.test(msg.name)) { break; }
                    const file = path.join(resolveCustomLogosDir(msg.dir), msg.name);
                    const answer = await vscode.window.showWarningMessage(
                        `Move "${msg.name}" to the trash? New projects will no longer get it.`,
                        { modal: true }, 'Move to Trash'
                    );
                    if (answer === 'Move to Trash') {
                        await vscode.workspace.fs.delete(vscode.Uri.file(file), { useTrash: true });
                        sendCustomLogos(msg.dir);
                    }
                    break;
                }
                case 'openFolder': {
                    const folder = resolveCustomLogosDir(msg.dir);
                    fs.mkdirSync(folder, { recursive: true });
                    await vscode.env.openExternal(vscode.Uri.file(folder));
                    break;
                }
                case 'requestLogo':
                    await vscode.env.openExternal(vscode.Uri.parse(LOGO_REQUEST_URL));
                    break;
                case 'browseLogos':
                    await vscode.commands.executeCommand('latex-forge.browseLogos');
                    break;
            }
        } catch (err) {
            post({ type: 'error', message: String(err) });
        }
    });

    panel.onDidDispose(() => {
        panel = undefined;
    });
}
