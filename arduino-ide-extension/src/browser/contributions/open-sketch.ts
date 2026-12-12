import { nls } from '@theia/core/lib/common/nls';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { injectable } from '@theia/core/shared/inversify';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { LabelProvider } from '@theia/core/lib/browser/label-provider';
import {
  SketchesError,
  SketchesService,
  SketchRef,
} from '../../common/protocol';
import { ArduinoMenus } from '../menu/arduino-menus';
import {
  Command,
  CommandRegistry,
  KeybindingRegistry,
  MenuModelRegistry,
  Sketch,
  SketchContribution,
  URI,
} from './contribution';
import { DialogService } from '../dialog-service';
import { OpenFileAsTab } from './open-file-as-tab';

export type SketchLocation = string | URI | SketchRef;
export namespace SketchLocation {
  export function toUri(location: SketchLocation): URI {
    if (typeof location === 'string') {
      return new URI(location);
    } else if (SketchRef.is(location)) {
      return toUri(location.uri);
    } else {
      return location;
    }
  }
  export function is(arg: unknown): arg is SketchLocation {
    return typeof arg === 'string' || arg instanceof URI || SketchRef.is(arg);
  }
}

@injectable()
export class OpenSketch extends SketchContribution {
  override registerCommands(registry: CommandRegistry): void {
    registry.registerCommand(OpenSketch.Commands.OPEN_SKETCH, {
      execute: async (arg) => {
        if (SketchLocation.is(arg)) {
          return this.openSketch(arg);
        }
        const selected = await this.selectFile();
        if (!selected) {
          return;
        }
        if (Sketch.isSketchFile(selected)) {
          return this.openSketch(await this.toSketch(selected));
        }
        // Any other file opens as a tab of this window, its sketch does not change.
        return this.commandService.executeCommand(
          OpenFileAsTab.Commands.OPEN_FILE_AS_TAB.id,
          selected
        );
      },
    });
  }

  override registerMenus(registry: MenuModelRegistry): void {
    registry.registerMenuAction(ArduinoMenus.FILE__SKETCH_GROUP, {
      commandId: OpenSketch.Commands.OPEN_SKETCH.id,
      label: nls.localize('vscode/workspaceActions/openFileFolder', 'Open...'),
      order: '2',
    });
  }

  override registerKeybindings(registry: KeybindingRegistry): void {
    registry.registerKeybinding({
      command: OpenSketch.Commands.OPEN_SKETCH.id,
      keybinding: 'CtrlCmd+O',
    });
  }

  private async openSketch(toOpen: SketchLocation | undefined): Promise<void> {
    if (!toOpen) {
      return;
    }
    const uri = SketchLocation.toUri(toOpen);
    try {
      await this.sketchesService.loadSketch(uri.toString());
    } catch (err) {
      if (SketchesError.NotFound.is(err)) {
        this.messageService.error(err.message);
      }
      throw err;
    }
    // The files of the sketch become tabs of this window instead of opening a new one.
    await this.commandService.executeCommand(
      OpenFileAsTab.Commands.OPEN_SKETCH_AS_TABS.id,
      FileUri.fsPath(uri)
    );
  }

  /**
   * Any file can be opened: an `.ino` (`.pde`) opens its sketch, anything else opens as a tab.
   */
  private async selectFile(): Promise<URI | undefined> {
    const defaultPath = await this.defaultPath();
    const { filePaths } = await this.dialogService.showOpenDialog({
      defaultPath,
      properties: ['createDirectory', 'openFile'],
      filters: [
        {
          name: nls.localize('vscode/dialogMainService/allFiles', 'All Files'),
          extensions: ['*'],
        },
        {
          name: nls.localize('arduino/sketch/sketch', 'Sketch'),
          extensions: ['ino', 'pde'],
        },
      ],
    });
    if (!filePaths.length) {
      return undefined;
    }
    if (filePaths.length > 1) {
      this.logger.warn(
        `Multiple files were selected: ${filePaths}. Using the first one.`
      );
    }
    return new URI(await this.fileSystemExt.getUri(filePaths[0]));
  }

  private async toSketch(sketchFileUri: URI): Promise<Sketch | undefined> {
    const sketch = await this.sketchesService.getSketchFolder(
      sketchFileUri.toString()
    );
    if (sketch) {
      return sketch;
    }
    return promptMoveSketch(sketchFileUri, {
      fileService: this.fileService,
      sketchesService: this.sketchesService,
      labelProvider: this.labelProvider,
      dialogService: this.dialogService,
    });
  }
}

export namespace OpenSketch {
  export namespace Commands {
    export const OPEN_SKETCH: Command = {
      id: 'arduino-open-sketch',
    };
  }
}

export async function promptMoveSketch(
  sketchFileUri: string | URI,
  options: {
    fileService: FileService;
    sketchesService: SketchesService;
    labelProvider: LabelProvider;
    dialogService: DialogService;
  }
): Promise<Sketch | undefined> {
  const { fileService, sketchesService, labelProvider, dialogService } =
    options;
  const uri =
    sketchFileUri instanceof URI ? sketchFileUri : new URI(sketchFileUri);
  const name = uri.path.name;
  const nameWithExt = labelProvider.getName(uri);
  const { response } = await dialogService.showMessageBox({
    title: nls.localize('arduino/sketch/moving', 'Moving'),
    type: 'question',
    buttons: [
      nls.localize('vscode/issueMainService/cancel', 'Cancel'),
      nls.localize('vscode/issueMainService/ok', 'OK'),
    ],
    message: nls.localize(
      'arduino/sketch/movingMsg',
      'The file "{0}" needs to be inside a sketch folder named "{1}".\nCreate this folder, move the file, and continue?',
      nameWithExt,
      name
    ),
  });
  if (response === 1) {
    // OK
    const newSketchUri = uri.parent.resolve(name);
    const exists = await fileService.exists(newSketchUri);
    if (exists) {
      await dialogService.showMessageBox({
        type: 'error',
        title: nls.localize('vscode/dialog/dialogErrorMessage', 'Error'),
        message: nls.localize(
          'arduino/sketch/cantOpen',
          'A folder named "{0}" already exists. Can\'t open sketch.',
          name
        ),
      });
      return undefined;
    }
    await fileService.createFolder(newSketchUri);
    await fileService.move(
      uri,
      new URI(newSketchUri.resolve(nameWithExt).toString())
    );
    return sketchesService.getSketchFolder(newSketchUri.toString());
  }
}
