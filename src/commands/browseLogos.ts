import * as path from 'path';
import * as vscode from 'vscode';
import { ensureCliAvailable } from '../cliDetection';
import { execLatexForge } from '../cliRunner';
import {
    CatalogueResult,
    LOGO_REQUEST_URL,
    loadCatalogue,
    loadCatalogueThenRefresh,
    updateCatalogueIndex,
} from '../logos';
import { getNonce } from '../webviewUtils';
import { addLogoToProject, pickProjectFolder, projectFolders } from './addLogo';
import { readProfile, showInstitutionInProfile } from './editProfile';

/** Where the catalogue's rules and the trademark notice live. */
const LOGO_NOTICE_URL = 'https://github.com/thmsgo18/latex-forge-gallery/blob/main/logos/NOTICE.md';

let currentPanel: vscode.WebviewPanel | undefined;

interface WebviewMessage {
    type: 'ready' | 'refresh' | 'use' | 'add' | 'openLink' | 'requestLogo';
    ref?: string;
    url?: string;
}

/** What the gallery shows about the user's profile and open project. */
interface GalleryContext {
    universityId: string;
    facultyId: string;
    /** Name of the open project folder(s), empty when none is open. */
    projects: string[];
}

function galleryContext(): GalleryContext {
    const profile = readProfile();
    return {
        universityId: profile.university_id ?? '',
        facultyId: profile.faculty_id ?? '',
        projects: projectFolders().map((dir) => path.basename(dir)),
    };
}

/**
 * "LaTeX Forge: Browse Logo Gallery": every institution of the logo catalogue
 * with its logos and components. Each one can be chosen for the profile
 * (`latex-forge logo use`) or put into the open project (`latex-forge logo add`).
 */
export async function browseLogosCommand(outputChannel: vscode.OutputChannel): Promise<void> {
    if (!(await ensureCliAvailable())) {
        return;
    }
    if (currentPanel) {
        currentPanel.reveal(vscode.ViewColumn.One);
        return;
    }

    const panel = vscode.window.createWebviewPanel(
        'latexForgeLogoGallery',
        'LaTeX Forge: Logo Gallery',
        vscode.ViewColumn.One,
        { enableScripts: true, retainContextWhenHidden: true }
    );
    currentPanel = panel;

    const post = (message: unknown) => { void panel.webview.postMessage(message); };
    const sendContext = () => post({ type: 'context', context: galleryContext() });
    const log = (text: string) => outputChannel.append(text);
    const showCatalogue = (result: CatalogueResult) => {
        post(result.ok
            ? { type: 'catalogue', institutions: result.institutions }
            : { type: 'catalogueError', message: result.error });
        sendContext();
    };
    const sendCatalogue = async (refresh: boolean) => {
        post({ type: 'loading' });
        if (refresh) {
            await updateCatalogueIndex(log);
            showCatalogue(await loadCatalogue());
        } else {
            await loadCatalogueThenRefresh(showCatalogue, {
                load: loadCatalogue,
                update: () => updateCatalogueIndex(log),
            });
        }
    };

    const folders = vscode.workspace.onDidChangeWorkspaceFolders(sendContext);
    panel.onDidDispose(() => {
        folders.dispose();
        currentPanel = undefined;
    });

    panel.webview.onDidReceiveMessage(async (msg: WebviewMessage) => {
        switch (msg.type) {
            case 'ready':
                await sendCatalogue(false);
                break;
            case 'refresh':
                await sendCatalogue(true);
                break;
            case 'use': {
                if (!msg.ref) { break; }
                outputChannel.appendLine(`$ latex-forge logo use ${msg.ref}`);
                const result = await execLatexForge(['logo', 'use', msg.ref]);
                outputChannel.append(result.stdout + result.stderr);
                if (result.exitCode === 0) {
                    showInstitutionInProfile();
                    void vscode.window.showInformationMessage(
                        'Profile updated: new projects will get these logos in assets/logos/.'
                    );
                } else {
                    void vscode.window.showErrorMessage(
                        `The profile could not be updated: ${result.stderr.trim() || 'see the LaTeX Forge output'}`
                    );
                }
                sendContext();
                break;
            }
            case 'add': {
                if (!msg.ref) { break; }
                const project = await pickProjectFolder();
                if (!project) {
                    void vscode.window.showWarningMessage('Open a LaTeX Forge project folder first.');
                    break;
                }
                await addLogoToProject(msg.ref, project, outputChannel);
                break;
            }
            case 'openLink':
                if (msg.url && /^https:\/\//.test(msg.url)) {
                    await vscode.env.openExternal(vscode.Uri.parse(msg.url));
                }
                break;
            case 'requestLogo':
                await vscode.env.openExternal(vscode.Uri.parse(LOGO_REQUEST_URL));
                break;
        }
    });

    panel.webview.html = renderLogoGalleryHtml(getNonce());
}

/** Exported for tests. Data arrives by message; the page builds the DOM itself. */
export function renderLogoGalleryHtml(nonce: string): string {
    const csp = [
        "default-src 'none'",
        'img-src https: data:',
        `style-src 'nonce-${nonce}'`,
        `script-src 'nonce-${nonce}'`,
    ].join('; ');

    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="${csp}" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>LaTeX Forge: Logo Gallery</title>
    <style nonce="${nonce}">
        *, *::before, *::after { box-sizing: border-box; }
        body {
            font-family: var(--vscode-font-family);
            font-size: var(--vscode-font-size);
            color: var(--vscode-foreground);
            padding: 16px;
            margin: 0;
        }
        a { color: var(--vscode-textLink-foreground); cursor: pointer; text-decoration: none; }
        a:hover { text-decoration: underline; }

        /* ── Toolbar ── */
        .toolbar { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
        .toolbar label { font-weight: 600; white-space: nowrap; }
        select {
            background: var(--vscode-dropdown-background);
            color: var(--vscode-dropdown-foreground);
            border: 1px solid var(--vscode-dropdown-border);
            border-radius: 2px; padding: 4px 8px;
        }
        #search {
            flex: 1; min-width: 180px; padding: 4px 8px;
            background: var(--vscode-input-background);
            color: var(--vscode-input-foreground);
            border: 1px solid var(--vscode-input-border, transparent);
            border-radius: 2px;
            font-family: var(--vscode-font-family); font-size: var(--vscode-font-size);
        }
        #search:focus { outline: 1px solid var(--vscode-focusBorder); }
        #search::placeholder { color: var(--vscode-input-placeholderForeground); }
        .count { opacity: 0.7; white-space: nowrap; margin-left: auto; margin-right: 4px; }

        /* ── Context banner ── */
        .banner {
            display: flex; gap: 16px; flex-wrap: wrap; align-items: center;
            padding: 8px 12px; margin-bottom: 16px; border-radius: 4px;
            background: var(--vscode-textBlockQuote-background, var(--vscode-editorWidget-background));
            border-left: 3px solid var(--vscode-textLink-foreground);
            font-size: 0.92em;
        }
        .banner strong { font-weight: 600; }
        .banner .muted { opacity: 0.75; }

        /* ── Buttons ── */
        .button {
            background: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
            border: none; border-radius: 2px; padding: 4px 10px; cursor: pointer;
            font-family: var(--vscode-font-family); font-size: 0.9em; white-space: nowrap;
        }
        .button:hover { background: var(--vscode-button-hoverBackground); }
        .button:disabled { opacity: 0.5; cursor: default; }
        .button-secondary {
            background: var(--vscode-button-secondaryBackground);
            color: var(--vscode-button-secondaryForeground);
        }
        .button-secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }

        /* ── Grid & cards ── */
        .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 16px; }
        .card {
            border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border));
            border-radius: 4px; overflow: hidden; display: flex; flex-direction: column;
            background: var(--vscode-editorWidget-background);
        }
        .card.selected { border-color: var(--vscode-testing-iconPassed, #3fb950); }
        /* Logos are drawn for a white page: show them on one. */
        .tile {
            background: #ffffff; height: 120px; padding: 14px 18px;
            display: flex; align-items: center; justify-content: center;
        }
        .tile.dark { background: #1e1e1e; }
        .tile img { max-width: 100%; max-height: 100%; object-fit: contain; }
        .tile .none { color: #666; font-size: 0.85em; }
        .card-body { padding: 12px; display: flex; flex-direction: column; gap: 6px; flex: 1; }
        .card-title { margin: 0; font-size: 1.02em; }
        .meta { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
        .badge {
            font-size: 0.72em; text-transform: uppercase; letter-spacing: 0.04em;
            background: var(--vscode-badge-background); color: var(--vscode-badge-foreground);
            border-radius: 2px; padding: 2px 6px;
        }
        .badge-selected {
            background: color-mix(in srgb, var(--vscode-testing-iconPassed, #3fb950) 20%, transparent);
            color: var(--vscode-testing-iconPassed, #3fb950);
            border: 1px solid var(--vscode-testing-iconPassed, #3fb950);
        }
        .aliases { margin: 0; font-size: 0.82em; opacity: 0.7; }
        .variants { display: flex; gap: 6px; }
        .variant {
            width: 46px; height: 26px; border-radius: 3px; padding: 3px;
            display: flex; align-items: center; justify-content: center; background: #fff;
            border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border));
        }
        .variant.dark { background: #1e1e1e; }
        .variant img { max-width: 100%; max-height: 100%; object-fit: contain; }
        .actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; padding: 4px 0 2px; }

        /* ── Components ── */
        details { font-size: 0.9em; }
        summary { cursor: pointer; opacity: 0.85; padding: 2px 0; }
        .components { list-style: none; margin: 6px 0 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
        .component {
            display: grid; grid-template-columns: 84px 1fr; gap: 10px; align-items: center;
            padding: 6px; border-radius: 3px;
            border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border));
        }
        .component.selected { border-color: var(--vscode-testing-iconPassed, #3fb950); }
        .thumb {
            width: 84px; height: 44px; background: #fff; border-radius: 2px; padding: 3px;
            display: flex; align-items: center; justify-content: center;
        }
        .thumb img { max-width: 100%; max-height: 100%; object-fit: contain; }
        .thumb .none { color: #666; font-size: 0.68em; text-align: center; line-height: 1.1; }
        .component-name { font-weight: 600; }
        .component-actions { display: flex; gap: 6px; margin-top: 4px; flex-wrap: wrap; }
        .component-actions .button { padding: 2px 8px; font-size: 0.85em; }

        /* ── Misc ── */
        .status { opacity: 0.8; }
        .status-error { color: var(--vscode-errorForeground); }
        footer { margin-top: 24px; font-size: 0.85em; opacity: 0.8; }
    </style>
</head>
<body>
    <div class="toolbar">
        <label for="type-filter">Type</label>
        <select id="type-filter">
            <option value="">All</option>
            <option value="university">Universities</option>
            <option value="school">Schools</option>
            <option value="institute">Institutes</option>
            <option value="other">Other</option>
        </select>
        <input type="search" id="search" placeholder="Search a university, a UFR, an IUT, an acronym, a city…" />
        <span class="count" id="count"></span>
        <button class="button button-secondary" id="refresh">↺ Refresh</button>
    </div>
    <div class="banner" id="banner" hidden></div>
    <p class="status" id="status">Loading the logo catalogue…</p>
    <div class="grid" id="grid"></div>
    <footer>
        Your institution is missing? <a id="request">Ask for it to be added</a>.
        These logos are trademarks of their institutions, shared to identify them on documents
        about them (<a id="notice">notice</a>).
    </footer>

    <script nonce="${nonce}">
        const vscode = acquireVsCodeApi();
        const $ = (id) => document.getElementById(id);
        const NOTICE_URL = ${JSON.stringify(LOGO_NOTICE_URL)};
        const TYPE_LABELS = { university: 'University', school: 'School', institute: 'Institute', other: 'Other' };

        let institutions = [];
        let context = { universityId: '', facultyId: '', projects: [] };

        // Same matching rule as the CLI: case, accents and punctuation ignored.
        function normalize(text) {
            return String(text || '').normalize('NFKD').replace(/[\\u0300-\\u036f]/g, '')
                .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        }

        function el(tag, className, text) {
            const node = document.createElement(tag);
            if (className) { node.className = className; }
            if (text !== undefined) { node.textContent = text; }
            return node;
        }

        function defaultLogo(logos) {
            return (logos || []).find((l) => l.default) || (logos || [])[0];
        }

        function logoImage(logo, alt) {
            if (!logo) { return null; }
            if (logo.format === 'pdf') { return el('span', 'none', 'PDF'); }
            const img = el('img');
            img.src = logo.url;
            img.alt = alt;
            img.loading = 'lazy';
            return img;
        }

        function button(label, secondary, onClick, title) {
            const b = el('button', 'button' + (secondary ? ' button-secondary' : ''), label);
            b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
            if (title) { b.title = title; }
            return b;
        }

        function addButton(ref) {
            const none = context.projects.length === 0;
            const label = context.projects.length === 1 ? 'Add to ' + context.projects[0] : 'Add to project';
            const b = button(label, true, () => vscode.postMessage({ type: 'add', ref }),
                none ? 'Open a LaTeX Forge project to add logos to it' : 'Copy the logos into assets/logos/ and use them on the title page');
            b.disabled = none;
            return b;
        }

        function useButton(ref, selected) {
            const b = button(selected ? '✓ In your profile' : 'Use in my profile', selected,
                () => vscode.postMessage({ type: 'use', ref }),
                'Every new project gets these logos');
            b.disabled = selected;
            return b;
        }

        function renderBanner() {
            const banner = $('banner');
            const inst = institutions.find((i) => i.id === context.universityId);
            const comp = inst && inst.components.find((c) => c.id === context.facultyId);
            const parts = [];
            const profile = el('span');
            if (inst) {
                profile.append('Your profile: ', el('strong', '', comp ? comp.name + ' — ' + inst.name : inst.name));
            } else {
                profile.append(el('span', 'muted', 'No institution in your profile yet: new projects get no institution logo.'));
            }
            parts.push(profile);
            const project = el('span', 'muted', context.projects.length
                ? 'Open project: ' + context.projects.join(', ')
                : 'No LaTeX project open: "Add to project" needs one.');
            parts.push(project);
            banner.replaceChildren(...parts);
            banner.hidden = !institutions.length;
        }

        function componentRow(inst, comp) {
            const selected = inst.id === context.universityId && comp.id === context.facultyId;
            const row = el('li', 'component' + (selected ? ' selected' : ''));
            const thumb = el('div', 'thumb');
            const logo = defaultLogo(comp.logos);
            const image = logoImage(logo, comp.name + ' logo');
            thumb.append(image || el('span', 'none', 'university logo'));
            const text = el('div');
            text.append(el('div', 'component-name', comp.name));
            const meta = el('div', 'meta');
            meta.append(el('span', 'badge', comp.type));
            if (comp.aliases && comp.aliases.length) {
                meta.append(el('span', 'aliases', comp.aliases.join(', ')));
            }
            text.append(meta);
            const actions = el('div', 'component-actions');
            actions.append(useButton(comp.ref, selected), addButton(comp.ref));
            text.append(actions);
            row.append(thumb, text);
            return row;
        }

        function card(inst, matchedComponents) {
            const selected = inst.id === context.universityId;
            const node = el('article', 'card' + (selected ? ' selected' : ''));

            const logo = defaultLogo(inst.logos);
            const tile = el('div', 'tile' + (logo && logo.variant === 'white' ? ' dark' : ''));
            tile.append(logoImage(logo, inst.name + ' logo') || el('span', 'none', 'No logo'));
            node.append(tile);

            const body = el('div', 'card-body');
            body.append(el('h3', 'card-title', inst.name));
            const meta = el('div', 'meta');
            meta.append(el('span', 'badge', TYPE_LABELS[inst.type] || inst.type));
            if (inst.city) { meta.append(el('span', 'badge', inst.city)); }
            if (inst.short_name && inst.short_name !== inst.name) { meta.append(el('span', 'badge', inst.short_name)); }
            if (selected) { meta.append(el('span', 'badge badge-selected', '✓ In your profile')); }
            body.append(meta);
            if (inst.aliases && inst.aliases.length) {
                body.append(el('p', 'aliases', 'Also: ' + inst.aliases.join(', ')));
            }

            const variants = el('div', 'variants');
            for (const v of inst.logos || []) {
                const chip = el('div', 'variant' + (v.variant === 'white' ? ' dark' : ''));
                chip.title = v.variant + (v.default ? ' (default)' : '') + ' · ' + v.format.toUpperCase();
                chip.append(logoImage(v, inst.name + ' ' + v.variant) || el('span', 'none', v.format));
                variants.append(chip);
            }
            if (inst.logos && inst.logos.length > 1) { body.append(variants); }

            // The institution's own actions come before its (possibly long) component list.
            const actions = el('div', 'actions');
            actions.append(useButton(inst.ref, selected && !context.facultyId), addButton(inst.ref));
            if (inst.website) {
                const site = el('a', '', 'Website ↗');
                site.addEventListener('click', () => vscode.postMessage({ type: 'openLink', url: inst.website }));
                actions.append(site);
            }
            body.append(actions);

            const comps = inst.components || [];
            if (comps.length) {
                const details = el('details');
                // A search that found components shows only those.
                const shown = matchedComponents.size ? comps.filter((c) => matchedComponents.has(c.id)) : comps;
                const label = matchedComponents.size
                    ? shown.length + ' of ' + comps.length + ' components match'
                    : comps.length + (comps.length === 1 ? ' component' : ' components') + ' (UFR, faculties, IUT…)';
                details.append(el('summary', '', label));
                const list = el('ul', 'components');
                for (const comp of shown) {
                    list.append(componentRow(inst, comp));
                }
                details.append(list);
                details.open = matchedComponents.size > 0
                    || (selected && comps.some((c) => c.id === context.facultyId));
                body.append(details);
            }
            node.append(body);
            return node;
        }

        function render() {
            const type = $('type-filter').value;
            const words = normalize($('search').value).split(' ').filter(Boolean);
            const grid = $('grid');
            const cards = [];
            const sorted = institutions.slice().sort((a, b) => normalize(a.name).localeCompare(normalize(b.name)));
            for (const inst of sorted) {
                if (type && inst.type !== type) { continue; }
                const own = normalize([inst.name, inst.short_name, inst.city, inst.id, ...(inst.aliases || [])].join(' '));
                const matched = new Set();
                if (words.length) {
                    for (const comp of inst.components || []) {
                        const hay = own + ' ' + normalize([comp.name, comp.id, comp.type, ...(comp.aliases || [])].join(' '));
                        if (words.every((w) => hay.includes(w)) && !words.every((w) => own.includes(w))) {
                            matched.add(comp.id);
                        }
                    }
                    if (!words.every((w) => own.includes(w)) && matched.size === 0) { continue; }
                }
                cards.push(card(inst, matched));
            }
            grid.replaceChildren(...cards);
            $('count').textContent = cards.length + ' / ' + institutions.length
                + (institutions.length === 1 ? ' institution' : ' institutions');
            $('status').hidden = cards.length !== 0;
            if (!cards.length && institutions.length) {
                $('status').className = 'status';
                $('status').textContent = 'No institution matches. Yours is missing? Ask for it to be added (link below).';
            }
            renderBanner();
        }

        window.addEventListener('message', (event) => {
            const msg = event.data;
            if (msg.type === 'loading') {
                $('status').hidden = false;
                $('status').className = 'status';
                $('status').textContent = 'Loading the logo catalogue…';
            } else if (msg.type === 'catalogue') {
                institutions = msg.institutions || [];
                render();
            } else if (msg.type === 'catalogueError') {
                institutions = [];
                $('grid').replaceChildren();
                $('status').hidden = false;
                $('status').className = 'status status-error';
                $('status').textContent = 'The logo catalogue could not be loaded: ' + msg.message;
            } else if (msg.type === 'context') {
                context = msg.context;
                if (institutions.length) { render(); }
            }
        });

        $('type-filter').addEventListener('change', render);
        $('search').addEventListener('input', render);
        $('refresh').addEventListener('click', () => vscode.postMessage({ type: 'refresh' }));
        $('request').addEventListener('click', () => vscode.postMessage({ type: 'requestLogo' }));
        $('notice').addEventListener('click', () => vscode.postMessage({ type: 'openLink', url: NOTICE_URL }));
        $('search').focus();
        vscode.postMessage({ type: 'ready' });
    </script>
</body>
</html>`;
}
