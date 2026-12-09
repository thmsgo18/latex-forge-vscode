import * as fs from 'fs';
import * as vscode from 'vscode';
import { ensureCliAvailable } from '../cliDetection';
import { execLatexForge } from '../cliRunner';
import { LOGO_REQUEST_URL, loadCatalogue } from '../logos';

interface LogoPickItem extends vscode.QuickPickItem {
    ref?: string;
    request?: boolean;
}

interface AddLogoReport {
    files: string[];
    university: string | null;
    faculty: string | null;
    placeholders: string[];
    warnings: string[];
}

/** Workspace folders holding a LaTeX project (a .tex file at their root). */
export function projectFolders(): string[] {
    return (vscode.workspace.workspaceFolders ?? [])
        .map((f) => f.uri.fsPath)
        .filter((dir) => {
            try {
                return fs.readdirSync(dir).some((name) => name.endsWith('.tex'));
            } catch {
                return false;
            }
        });
}

/** The project to add logos to: the only one open, or the one the user picks. */
export async function pickProjectFolder(): Promise<string | undefined> {
    const candidates = projectFolders();
    if (candidates.length <= 1) {
        return candidates[0];
    }
    return vscode.window.showQuickPick(candidates, { title: 'Add logos to which project?' });
}

/**
 * Runs `latex-forge logo add <ref> --project <project>`, which copies the
 * logos into assets/logos/ and points the title page at them, and reports
 * the outcome. Returns true when logos were added.
 */
export async function addLogoToProject(
    ref: string, project: string, outputChannel: vscode.OutputChannel
): Promise<boolean> {
    outputChannel.appendLine(`$ latex-forge logo add ${ref} --project ${project} --json`);
    const result = await execLatexForge(['logo', 'add', ref, '--project', project, '--json']);
    outputChannel.append(result.stdout + result.stderr);

    let report: AddLogoReport | undefined;
    try {
        report = JSON.parse(result.stdout) as AddLogoReport;
    } catch {
        report = undefined;
    }
    if (result.exitCode !== 0 || !report) {
        const reason = report?.warnings.join('; ') || result.stderr.trim() || 'see the LaTeX Forge output';
        void vscode.window.showErrorMessage(`No logo could be added: ${reason}`);
        return false;
    }

    const where = report.placeholders.length
        ? ' The title page now uses them.'
        : ' Include them with \\includegraphics{assets/logos/<file>}.';
    void vscode.window.showInformationMessage(
        `Added ${report.files.join(', ')} to assets/logos/.${where}`
    );
    if (report.warnings.length) {
        void vscode.window.showWarningMessage(report.warnings.join('; '));
    }
    return true;
}

/**
 * "LaTeX Forge: Add Institution Logo to Project": picks a university or one
 * of its components from the catalogue and runs `latex-forge logo add`, which
 * copies the logos into assets/logos/ and points the title page at them.
 */
export async function addLogoCommand(outputChannel: vscode.OutputChannel): Promise<void> {
    if (!(await ensureCliAvailable())) {
        return;
    }
    const project = await pickProjectFolder();
    if (!project) {
        void vscode.window.showWarningMessage('Open a LaTeX Forge project folder first.');
        return;
    }

    const quickPick = vscode.window.createQuickPick<LogoPickItem>();
    quickPick.title = 'Add Institution Logo to Project';
    quickPick.placeholder = 'Type a university, a UFR, a faculty, an acronym…';
    quickPick.matchOnDescription = true;
    quickPick.matchOnDetail = true;
    quickPick.busy = true;
    // Listen before loading, so closing the picker while the catalogue is
    // still loading ends the command instead of leaving it waiting.
    const picked = new Promise<LogoPickItem | undefined>((resolve) => {
        quickPick.onDidAccept(() => resolve(quickPick.selectedItems[0]));
        quickPick.onDidHide(() => resolve(undefined));
    });
    quickPick.show();

    const catalogue = await loadCatalogue();
    if (!catalogue.ok) {
        quickPick.dispose();
        void vscode.window.showErrorMessage(catalogue.error);
        return;
    }

    const items: LogoPickItem[] = [];
    for (const inst of catalogue.institutions) {
        items.push({
            label: `$(mortar-board) ${inst.name}`,
            description: [inst.short_name, inst.city].filter(Boolean).join(' · '),
            detail: inst.aliases.length ? `Also: ${inst.aliases.join(', ')}` : undefined,
            ref: inst.ref,
        });
        for (const comp of inst.components) {
            items.push({
                label: `$(blank) ${comp.name}`,
                description: inst.name,
                detail: comp.logos.length ? comp.aliases.join(', ') || undefined
                    : 'No logo of its own: the university logo is used',
                ref: comp.ref,
            });
        }
    }
    items.push(
        { label: '', kind: vscode.QuickPickItemKind.Separator },
        { label: '$(comment-discussion) My institution is missing…', request: true },
    );
    quickPick.items = items;
    quickPick.busy = false;

    const choice = await picked;
    quickPick.dispose();
    if (!choice) {
        return;
    }
    if (choice.request) {
        await vscode.env.openExternal(vscode.Uri.parse(LOGO_REQUEST_URL));
        return;
    }
    if (!choice.ref) {
        return;
    }
    await addLogoToProject(choice.ref, project, outputChannel);
}
