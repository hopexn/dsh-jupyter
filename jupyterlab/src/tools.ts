import { ToolSchema } from './types';

/**
 * The notebook is the source of truth. These tools deliberately operate on
 * stable cell ids rather than whole-notebook replacement, which keeps the
 * user's manual edits and undo history meaningful.
 */
export const NOTEBOOK_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'read_notebook',
      description:
        'Read the current live notebook: cell ids, positions, types, sources and selected cell. Use this after the user says they edited something manually, or whenever you are unsure about current state.',
      parameters: {
        type: 'object',
        properties: {
          include_outputs: {
            type: 'boolean',
            description: 'Include a compact text rendering of code cell outputs.'
          },
          cell_ids: {
            type: 'array',
            description: 'Optional subset of cell ids to read.',
            items: { type: 'string' }
          }
        },
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'read_cell',
      description:
        'Read one cell in full, including complete source and execution outputs. Call this before editing a cell whose source was truncated or not included in context.',
      parameters: {
        type: 'object',
        properties: {
          cell_id: { type: 'string', description: 'Stable cell id.' }
        },
        required: ['cell_id'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'insert_cell',
      description:
        'Insert a new cell into the notebook. By default it is appended at the end. Use after_cell_id to place it next to an existing cell. The notebook stays open and editable; do not recreate whole notebooks.',
      parameters: {
        type: 'object',
        properties: {
          cell_type: {
            type: 'string',
            enum: ['code', 'markdown', 'raw'],
            description:
              'Cell type. Use markdown for explanations and code for executable work.'
          },
          source: {
            type: 'string',
            description: 'Complete initial source for the cell.'
          },
          after_cell_id: {
            type: 'string',
            description: 'Optional stable id of the cell to insert after.'
          },
          index: {
            type: 'integer',
            description:
              'Optional zero-based insertion index. Ignored when after_cell_id is set.'
          }
        },
        required: ['cell_type', 'source'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'update_cell',
      description:
        'Replace the source of one existing cell, optionally changing its type. Only edit the cells that need to change. This fails safely if the user edited that same cell after you last read it; read it again and reapply.',
      parameters: {
        type: 'object',
        properties: {
          cell_id: { type: 'string', description: 'Stable id of the cell to update.' },
          source: { type: 'string', description: 'Complete replacement source.' },
          cell_type: {
            type: 'string',
            enum: ['code', 'markdown', 'raw'],
            description: 'Optional new type for the cell.'
          }
        },
        required: ['cell_id', 'source'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_cell',
      description:
        'Delete one cell. Use sparingly and only when the user explicitly wants content removed. Do not delete a cell while it is running.',
      parameters: {
        type: 'object',
        properties: {
          cell_id: { type: 'string', description: 'Stable id of the cell to delete.' }
        },
        required: ['cell_id'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'move_cell',
      description: 'Reorder one cell within the current notebook.',
      parameters: {
        type: 'object',
        properties: {
          cell_id: { type: 'string', description: 'Stable id of the cell to move.' },
          after_cell_id: {
            type: 'string',
            description: 'Move the cell directly after this cell id.'
          },
          index: {
            type: 'integer',
            description: 'Target zero-based index. Ignored when after_cell_id is set.'
          }
        },
        required: ['cell_id'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'execute_cell',
      description:
        'Run one code cell in the live kernel and return its outputs. This is disabled while the user is actively editing a cell, so it never steals them out of edit mode. Only run code when asked, or when execution is needed to verify an edit.',
      parameters: {
        type: 'object',
        properties: {
          cell_id: {
            type: 'string',
            description: 'Stable id of the code cell to execute.'
          }
        },
        required: ['cell_id'],
        additionalProperties: false
      }
    }
  }
] as const satisfies ToolSchema[];

export const TOOL_LABELS: Record<string, string> = {
  read_notebook: '读取 Notebook',
  read_cell: '读取单元格',
  insert_cell: '插入单元格',
  update_cell: '修改单元格',
  delete_cell: '删除单元格',
  move_cell: '移动单元格',
  execute_cell: '执行单元格'
};
