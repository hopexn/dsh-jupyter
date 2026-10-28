import { JupyterFrontEnd, JupyterFrontEndPlugin } from '@jupyterlab/application';
import { ICommandPalette, ToolbarButton } from '@jupyterlab/apputils';
import { INotebookTracker, NotebookPanel } from '@jupyterlab/notebook';

import { ChatController } from './chat';
import { dshIcon } from './icons';
import { ChatWidget } from './widget';

const PLUGIN_ID = 'dsh-jupyterlab:plugin';
const COMMAND_OPEN = 'dsh-jupyterlab:open';
const COMMAND_NEW_CHAT = 'dsh-jupyterlab:new-chat';

/**
 * DeepSeek Harness for JupyterLab.
 *
 * The extension intentionally adds only a side panel and a notebook toolbar
 * button. It registers no notebook keybindings and does not wrap the notebook
 * editor, so JupyterLab's native double-click/Escape/Shift+Enter behavior is
 * left exactly as upstream ships it.
 */
const plugin: JupyterFrontEndPlugin<void> = {
  id: PLUGIN_ID,
  description:
    'Chat with DeepSeek to read and modify the current Jupyter Notebook while keeping native manual editing intact.',
  autoStart: true,
  requires: [INotebookTracker],
  optional: [ICommandPalette],
  activate: (
    app: JupyterFrontEnd,
    tracker: INotebookTracker,
    palette: ICommandPalette | null
  ): void => {
    const controller = new ChatController(tracker);
    const widget = new ChatWidget(controller);
    widget.id = 'dsh-jupyterlab-chat';

    app.shell.add(widget, 'right', { rank: 600 });

    const openPanel = (): void => {
      if (widget.isDisposed) {
        return;
      }
      void app.shell.activateById(widget.id);
      window.setTimeout(() => {
        const textarea =
          widget.node.querySelector<HTMLTextAreaElement>('.dsh-composer-input');
        textarea?.focus();
      }, 80);
    };

    app.commands.addCommand(COMMAND_OPEN, {
      label: 'DeepSeek：打开对话面板',
      caption: '用对话读取、修改和执行当前 Notebook 的单元格',
      icon: dshIcon,
      execute: openPanel
    });
    app.commands.addCommand(COMMAND_NEW_CHAT, {
      label: 'DeepSeek：新对话',
      caption: '清空当前 Notebook 的对话记录',
      icon: dshIcon,
      isEnabled: () => tracker.currentWidget !== null,
      execute: () => {
        controller.newChat();
        openPanel();
      }
    });

    if (palette) {
      palette.addItem({ command: COMMAND_OPEN, category: 'DeepSeek' });
      palette.addItem({ command: COMMAND_NEW_CHAT, category: 'DeepSeek' });
    }

    // Add the button to every notebook panel, including notebooks restored
    // from the workspace before this plugin activated. Using the tracker keeps
    // this reliable across JupyterLab restoration order.
    const addToolbarButton = (panel: NotebookPanel): void => {
      const name = 'dsh-open';
      const names = [...panel.toolbar.names()];
      if (names.includes(name)) {
        return;
      }
      const button = new ToolbarButton({
        icon: dshIcon,
        tooltip: 'DeepSeek：打开对话面板',
        onClick: () => {
          void app.commands.execute(COMMAND_OPEN);
        }
      });
      button.addClass('dsh-toolbar-button');
      if (names.includes('cellType')) {
        panel.toolbar.insertAfter('cellType', name, button);
      } else if (names.includes('spacer')) {
        panel.toolbar.insertBefore('spacer', name, button);
      } else {
        panel.toolbar.addItem(name, button);
      }
    };
    tracker.forEach(panel => addToolbarButton(panel));
    tracker.widgetAdded.connect((_sender, panel) => addToolbarButton(panel));

    // Show the tab once the workspace is restored, but never focus its
    // composer automatically: that would interrupt manual notebook editing.
    void app.restored.then(() => {
      if (!widget.isDisposed && tracker.currentWidget) {
        void app.shell.activateById(widget.id);
      }
    });
  }
};

export default plugin;
