import {
	StatusBar,
	StatusBarAlignment,
} from '@theia/core/lib/browser/status-bar/status-bar';
import { nls } from '@theia/core/lib/common/nls';
import URI from '@theia/core/lib/common/uri';
import { inject, injectable } from '@theia/core/shared/inversify';
import { Sketch } from '../../common/protocol';
import { CurrentSketch } from '../sketches-service-client-impl';
import { CoreServiceContribution } from './contribution';
import ignore from 'ignore';

const STATUS_BAR_ID = 'arduino-compile-target';
const CONFIG_FILE_NAME = 'compile.betteride';
/**
 * When there are more additional files than this, only their number is shown (the tooltip lists all of them).
 */
const MAX_LISTED_FILES = 3;

/**
 * Shows in the status bar what Verify/Upload will compile for the active editor:
 * the main `.ino` and the `.c`, `.cpp`, `.h` files of the sketch, or only an `.ino` outside of the sketch,
 * and that the upload is not available when the active file is not an `.ino`.
 */
@injectable()
export class CompileTargetStatus extends CoreServiceContribution {
	@inject(StatusBar)
	private readonly statusBar: StatusBar;

	override onStart(): void {
		this.editorManager.onCurrentEditorChanged(() => this.update());
		this.sketchServiceClient.onCurrentSketchDidChange(() => this.update());
		this.fileService.onDidFilesChange((event) => {
			if (event.changes.some(({ resource }) => resource.path.ext)) {
				this.update();
			}
		});
	}

	override onReady(): void {
		this.update();
	}

	private async update(): Promise<void> {
		const currentSketch = await this.sketchServiceClient.currentSketch();
		if (!CurrentSketch.isValid(currentSketch)) {
			this.statusBar.removeElement(STATUS_BAR_ID);
			return;
		}
		const sketch = await this.effectiveSketch(currentSketch);
		const { mainFileUri, mainFileOnly } = this.compileTarget(sketch);
		const selection = mainFileOnly
			? { mainFile: new URI(mainFileUri).path.base, additionalFiles: [] }
			: await this.selectFiles(sketch, new URI(mainFileUri).path.base);
		const { mainFile, additionalFiles } = selection;

		let files = mainFile;
		if (mainFileOnly) {
			files += ` ${nls.localize(
				'arduino/compileTarget/onlyThisFile',
				'(only this file)'
			)}`;
		} else if (additionalFiles.length > MAX_LISTED_FILES) {
			files += ` + ${nls.localize(
				'arduino/compileTarget/moreFiles',
				'{0} files',
				additionalFiles.length
			)}`;
		} else if (additionalFiles.length) {
			files += ` + ${additionalFiles.join(' + ')}`;
		}

		const tooltipLines = [
			nls.localize(
				'arduino/compileTarget/tooltip',
				'Verify and Upload compile:'
			),
			mainFile,
			...additionalFiles,
		];
		this.statusBar.setElement(STATUS_BAR_ID, {
			alignment: StatusBarAlignment.LEFT,
			text: `$(file-code) ${files}`,
			tooltip: tooltipLines.join('\n'),
			priority: 100,
		});
	}

	/**
	 * The files that are compiled, relative to the sketch folder: the main file and the other files that go with it.
	 * `compile.betteride` (the `.gitignore` format) in the sketch folder chooses the `.ino`, `.c` and `.cpp` files.
	 */
	private async selectFiles(
		sketch: Sketch,
		requestedMainFile: string
	): Promise<{ mainFile: string; additionalFiles: string[] }> {
		// Read from the disk: the sketch loaded at the start does not list the files created or removed since.
		const sketchUri = new URI(sketch.uri);
		const names = new Set<string>();
		try {
			const stat = await this.fileService.resolve(sketchUri);
			for (const child of stat.children ?? []) {
				if (child.isFile) {
					names.add(child.resource.path.base);
				}
			}
		} catch {
			for (const uri of [
				sketch.mainFileUri,
				...sketch.otherSketchFileUris,
				...sketch.additionalFileUris,
			]) {
				names.add(new URI(uri).path.base);
			}
		}
		let selected = (_name: string): boolean => true;
		if (names.has(CONFIG_FILE_NAME)) {
			try {
				const { value } = await this.fileService.read(
					sketchUri.resolve(CONFIG_FILE_NAME)
				);
				const rules = ignore().add(value);
				selected = (name) => rules.ignores(name);
			} catch {
				// Cannot be read: the compiler reports it.
			}
		}
		const isIno = (name: string) =>
			Sketch.Extensions.MAIN.some((ext) => name.endsWith(ext));
		const isUnit = (name: string) => /\.(c|cc|cpp|cxx|s)$/i.test(name);
		const sortedNames = Array.from(names).sort((left, right) =>
			left.localeCompare(right)
		);
		const inos = [
			requestedMainFile,
			...sortedNames.filter(
				(name) => isIno(name) && name !== requestedMainFile
			),
		].filter((name) => isIno(name) && selected(name));
		const mainFile = inos[0] ?? requestedMainFile;
		const additionalFiles = [
			...inos.slice(1),
			...sortedNames.filter(
				(name) =>
					!isIno(name) &&
					Sketch.Extensions.CODE_FILES.some((ext) => name.endsWith(ext)) &&
					(!isUnit(name) || selected(name))
			),
		];
		return { mainFile, additionalFiles };
	}
}
