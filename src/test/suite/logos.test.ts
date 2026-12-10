import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { renderLogoGalleryHtml } from '../../commands/browseLogos';
import { renderProfileHtml } from '../../commands/editProfile';
import {
    CatalogueInstitution,
    CatalogueResult,
    addCustomLogos,
    listCustomLogos,
    loadCatalogueThenRefresh,
    matchComponent,
    matchInstitution,
    normalizeName,
    parseCatalogueOutput,
    resolveCustomLogosDir,
} from '../../logos';
import { isHttpsUrl } from '../../webviewUtils';

const UPC: CatalogueInstitution = {
    id: 'universite-paris-cite',
    ref: 'universite-paris-cite',
    name: 'Université Paris Cité',
    short_name: 'UPCité',
    type: 'university',
    country: 'fr',
    city: 'Paris',
    region: 'Île-de-France',
    website: 'https://u-paris.fr',
    aliases: ['UPC', 'Paris Descartes'],
    logos: [],
    components: [{
        id: 'ufr-mathematiques-informatique',
        ref: 'universite-paris-cite/ufr-mathematiques-informatique',
        name: 'UFR de Mathématiques et Informatique',
        type: 'ufr',
        aliases: ['UFR Maths-Info'],
        logos: [],
    }],
};

suite('Logo catalogue helpers', () => {
    test('normalizeName ignores case, accents and punctuation (same rule as the CLI)', () => {
        assert.strictEqual(normalizeName('  Université PARIS-Cité '), 'universite paris cite');
    });

    test('matchInstitution matches names, short names and aliases exactly', () => {
        assert.strictEqual(matchInstitution([UPC], 'universite paris cite')?.id, UPC.id);
        assert.strictEqual(matchInstitution([UPC], 'upcité')?.id, UPC.id);
        assert.strictEqual(matchInstitution([UPC], 'Paris Descartes')?.id, UPC.id);
        assert.strictEqual(matchInstitution([UPC], 'Paris'), undefined);
        assert.strictEqual(matchInstitution([UPC, { ...UPC, id: 'other' }], 'UPC'), undefined);
    });

    test('matchComponent matches a component of the institution', () => {
        assert.strictEqual(matchComponent(UPC, 'ufr maths info')?.id, 'ufr-mathematiques-informatique');
        assert.strictEqual(matchComponent(UPC, 'Master Informatique'), undefined);
    });

    test('resolveCustomLogosDir expands ~ and defaults under ~/.latex-forge', () => {
        assert.strictEqual(resolveCustomLogosDir(''), path.join(os.homedir(), '.latex-forge', 'logos', 'custom'));
        assert.strictEqual(resolveCustomLogosDir('~/brand'), path.join(os.homedir(), 'brand'));
        assert.strictEqual(resolveCustomLogosDir('/opt/brand'), '/opt/brand');
    });

    test('addCustomLogos copies images and refuses other formats and duplicates', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-logos-'));
        const png = path.join(tmp, 'acme.png');
        const svg = path.join(tmp, 'acme.svg');
        fs.writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        fs.writeFileSync(svg, '<svg/>');
        const dir = path.join(tmp, 'custom');

        const first = addCustomLogos(dir, [png, svg]);
        assert.deepStrictEqual(first.added, ['acme.png']);
        assert.strictEqual(first.skipped.length, 1);
        assert.strictEqual(addCustomLogos(dir, [png]).skipped.length, 1);

        const listed = listCustomLogos(dir);
        assert.deepStrictEqual(listed.map((l) => l.name), ['acme.png']);
        assert.ok(listed[0].thumbnail?.startsWith('data:image/png;base64,'));
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    test('the profile form has the logo controls and may show https logos', () => {
        const html = renderProfileHtml('NONCE');
        for (const id of ['university_id', 'faculty_id', 'custom_logos_dir', 'company_logo', 'university-options']) {
            assert.ok(html.includes(`id="${id}"`), `${id} should be in the form`);
        }
        assert.ok(html.includes("img-src https: data:"));
        assert.ok(!html.includes("'unsafe-inline'"));
        assert.ok(html.includes('id="btn-browse-logos"'), 'the Logos section links to the logo gallery');
    });

    test('the logo gallery page only runs its own script and shows https logos', () => {
        const html = renderLogoGalleryHtml('NONCE');
        for (const id of ['type-filter', 'search', 'grid', 'banner', 'refresh', 'request']) {
            assert.ok(html.includes(`id="${id}"`), `${id} should be in the page`);
        }
        assert.ok(html.includes("script-src 'nonce-NONCE'"));
        assert.ok(html.includes('<script nonce="NONCE">'));
        assert.ok(html.includes("img-src https: data:"));
        assert.ok(!html.includes("'unsafe-inline'"));
    });
});

suite('Catalogue refresh when a panel opens', () => {
    const OLD: CatalogueResult = { ok: true, institutions: [UPC] };
    const NEW: CatalogueResult = { ok: true, institutions: [UPC, { ...UPC, id: 'uvsq', ref: 'uvsq' }] };

    /** A fake CLI: `load` returns the next result in line, `update` reports `updated`. */
    function fakeSource(results: CatalogueResult[], updated: boolean) {
        const calls: string[] = [];
        return {
            calls,
            source: {
                load: async () => { calls.push('load'); return results.shift()!; },
                update: async () => { calls.push('update'); return updated; },
            },
        };
    }

    test('shows the cached catalogue first, then the fresh one when it changed', async () => {
        const shown: CatalogueResult[] = [];
        const { calls, source } = fakeSource([OLD, NEW], true);
        await loadCatalogueThenRefresh((r) => shown.push(r), source);
        assert.deepStrictEqual(calls, ['load', 'update', 'load']);
        assert.deepStrictEqual(shown, [OLD, NEW]);
    });

    test('does not show the catalogue twice when nothing changed', async () => {
        const shown: CatalogueResult[] = [];
        const { source } = fakeSource([OLD, structuredClone(OLD)], true);
        await loadCatalogueThenRefresh((r) => shown.push(r), source);
        assert.deepStrictEqual(shown, [OLD]);
    });

    test('keeps the cached catalogue when the download fails (offline)', async () => {
        const shown: CatalogueResult[] = [];
        const { calls, source } = fakeSource([OLD], false);
        await loadCatalogueThenRefresh((r) => shown.push(r), source);
        assert.deepStrictEqual(calls, ['load', 'update']);
        assert.deepStrictEqual(shown, [OLD]);
    });

    test('never replaces a loaded catalogue with an error', async () => {
        const shown: CatalogueResult[] = [];
        const { source } = fakeSource([OLD, { ok: false, error: 'boom' }], true);
        await loadCatalogueThenRefresh((r) => shown.push(r), source);
        assert.deepStrictEqual(shown, [OLD]);
    });
});

suite('Reading `latex-forge logo list --json`', () => {
    test('a successful run gives the institutions', () => {
        const stdout = JSON.stringify({ source: 'https://example.test/logos.json', institutions: [UPC] });
        assert.deepStrictEqual(parseCatalogueOutput({ exitCode: 0, stdout, stderr: '' }),
            { ok: true, institutions: [UPC] });
        assert.deepStrictEqual(parseCatalogueOutput({ exitCode: 0, stdout: '{}', stderr: '' }),
            { ok: true, institutions: [] });
    });

    test('a CLI without the logo command is asked to update', () => {
        const stderr = "usage: latex-forge ...\nlatex-forge: error: argument command: invalid choice: 'logo' (choose from 'new', 'build')";
        const result = parseCatalogueOutput({ exitCode: 2, stdout: '', stderr });
        assert.ok(!result.ok && /too old to know institution logos/.test(result.error));
    });

    test('other failures show the last line the CLI printed', () => {
        const stderr = 'Traceback ...\nLogo catalogue unavailable: Cannot load the logo catalogue: offline\n';
        assert.deepStrictEqual(parseCatalogueOutput({ exitCode: 1, stdout: '', stderr }),
            { ok: false, error: 'Logo catalogue unavailable: Cannot load the logo catalogue: offline' });
        assert.deepStrictEqual(parseCatalogueOutput({ exitCode: 1, stdout: '', stderr: '  ' }),
            { ok: false, error: 'The logo catalogue could not be loaded.' });
    });

    test('output that is not JSON is reported, not thrown', () => {
        const result = parseCatalogueOutput({ exitCode: 0, stdout: 'Logo catalogue up to date', stderr: '' });
        assert.ok(!result.ok && /Unexpected output/.test(result.error));
    });
});

suite('Links opened from a webview', () => {
    test('only https links are opened', () => {
        assert.ok(isHttpsUrl('https://u-paris.fr'));
        for (const url of [
            'http://u-paris.fr',
            'command:workbench.action.terminal.new',
            'file:///etc/passwd',
            'vscode://settings',
            'javascript:alert(1)',
            ' https://u-paris.fr',
            '',
            undefined,
            42,
        ]) {
            assert.strictEqual(isHttpsUrl(url), false, `${String(url)} must not be opened`);
        }
    });
});
