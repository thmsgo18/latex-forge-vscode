import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { renderLogoGalleryHtml } from '../../commands/browseLogos';
import { renderProfileHtml } from '../../commands/editProfile';
import {
    CatalogueInstitution,
    addCustomLogos,
    listCustomLogos,
    matchComponent,
    matchInstitution,
    normalizeName,
    resolveCustomLogosDir,
} from '../../logos';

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
