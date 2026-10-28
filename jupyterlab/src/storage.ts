import {
  ChatMessage,
  ConversationMeta,
  ConversationPayload,
  LLMMessage
} from './types';

const DB_NAME = 'dsh-jupyterlab';
const DB_VERSION = 1;
const THREADS = 'threads';
const PAYLOADS = 'payloads';
const ACTIVE_PREFIX = 'dsh-jupyterlab:active:';

interface ThreadRecord extends ConversationMeta {}
interface PayloadRecord extends ConversationPayload {
  id: string;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB error'));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction error'));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function normalizeMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages.map(message => {
    if (message.role !== 'assistant') {
      return message;
    }
    const restored = {
      ...message,
      parts: message.parts.map(part =>
        part.type === 'tool' && part.status === 'running'
          ? { ...part, status: 'stopped' as const }
          : part
      )
    };
    if (restored.status === 'streaming') {
      restored.status = 'stopped';
    }
    return restored;
  });
}

/**
 * Keep only complete model turns. A page refresh can interrupt a tool call
 * after the assistant tool_calls message has been persisted but before its
 * tool results exist; sending that history to the API would fail.
 */
export function sanitizeHistory(history: LLMMessage[]): LLMMessage[] {
  const clean: LLMMessage[] = [];
  for (let index = 0; index < history.length; index += 1) {
    const message = history[index];
    if (message.role === 'assistant' && message.tool_calls?.length) {
      const expected = new Set(message.tool_calls.map(call => call.id));
      let cursor = index + 1;
      while (cursor < history.length && history[cursor].role === 'tool') {
        expected.delete(history[cursor].tool_call_id ?? '');
        cursor += 1;
      }
      if (expected.size > 0) {
        break;
      }
      clean.push(message);
      clean.push(...history.slice(index + 1, cursor));
      index = cursor - 1;
      continue;
    }
    clean.push(message);
  }
  return clean;
}

/**
 * Durable, notebook-scoped conversation storage backed by IndexedDB.
 * A fallback in-memory store keeps the UI usable in locked-down browsers.
 */
export class ConversationStore {
  private _db: Promise<IDBDatabase> | null = null;
  private _memoryThreads = new Map<string, ThreadRecord>();
  private _memoryPayloads = new Map<string, PayloadRecord>();
  private _writeChain: Promise<void> = Promise.resolve();
  private _fallback = false;

  private _open(): Promise<IDBDatabase> {
    if (this._db) {
      return this._db;
    }
    this._db = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB is unavailable'));
        return;
      }
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(THREADS)) {
          const threads = db.createObjectStore(THREADS, { keyPath: 'id' });
          threads.createIndex('notebookPath', 'notebookPath', {
            unique: false
          });
          threads.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains(PAYLOADS)) {
          db.createObjectStore(PAYLOADS, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error('Could not open IndexedDB'));
    }).catch(error => {
      this._fallback = true;
      // eslint-disable-next-line no-console
      console.warn('dsh-jupyterlab conversation storage falling back to memory', error);
      throw error;
    });
    return this._db;
  }

  private async _database(): Promise<IDBDatabase | null> {
    try {
      return await this._open();
    } catch {
      return null;
    }
  }

  async list(notebookPath: string): Promise<ConversationMeta[]> {
    const db = await this._database();
    let records: ThreadRecord[];
    if (!db || this._fallback) {
      records = [...this._memoryThreads.values()].filter(
        record => record.notebookPath === notebookPath
      );
    } else {
      const transaction = db.transaction(THREADS, 'readonly');
      const index = transaction.objectStore(THREADS).index('notebookPath');
      records = await requestResult(index.getAll(notebookPath));
    }
    return records
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(record => ({ ...record }));
  }

  async load(
    id: string
  ): Promise<{ meta: ConversationMeta; payload: ConversationPayload } | null> {
    const db = await this._database();
    let meta: ConversationMeta | null = null;
    let payload: PayloadRecord | null = null;
    if (!db || this._fallback) {
      meta = this._memoryThreads.get(id) ?? null;
      payload = this._memoryPayloads.get(id) ?? null;
    } else {
      const transaction = db.transaction([THREADS, PAYLOADS], 'readonly');
      const [thread, storedPayload] = await Promise.all([
        requestResult(transaction.objectStore(THREADS).get(id)),
        requestResult(transaction.objectStore(PAYLOADS).get(id))
      ]);
      meta = (thread as ThreadRecord | undefined) ?? null;
      payload = (storedPayload as PayloadRecord | undefined) ?? null;
    }
    if (!meta) {
      return null;
    }
    return {
      meta: { ...meta },
      payload: {
        messages: normalizeMessages(payload?.messages ?? []),
        history: sanitizeHistory(payload?.history ?? []),
        ...(payload?.usage ? { usage: payload.usage } : {})
      }
    };
  }

  async save(meta: ConversationMeta, payload: ConversationPayload): Promise<void> {
    const thread: ThreadRecord = { ...meta };
    const content: PayloadRecord = {
      id: meta.id,
      messages: normalizeMessages(payload.messages),
      history: sanitizeHistory(payload.history),
      ...(payload.usage ? { usage: payload.usage } : {})
    };
    const write = async (): Promise<void> => {
      const db = await this._database();
      if (!db || this._fallback) {
        this._memoryThreads.set(meta.id, thread);
        this._memoryPayloads.set(meta.id, content);
        return;
      }
      const transaction = db.transaction([THREADS, PAYLOADS], 'readwrite');
      transaction.objectStore(THREADS).put(thread);
      transaction.objectStore(PAYLOADS).put(content);
      await transactionDone(transaction);
    };
    this._writeChain = this._writeChain.then(write, write);
    await this._writeChain;
  }

  /**
   * Move every conversation owned by one notebook path to another. This is
   * used when JupyterLab renames an open notebook, so threads follow the
   * document identity instead of the old path string.
   */
  async reassignNotebook(fromPath: string, toPath: string): Promise<void> {
    if (!fromPath || !toPath || fromPath === toPath) {
      return;
    }
    const write = async (): Promise<void> => {
      const db = await this._database();
      if (!db || this._fallback) {
        for (const [id, record] of this._memoryThreads) {
          if (record.notebookPath === fromPath) {
            this._memoryThreads.set(id, { ...record, notebookPath: toPath });
          }
        }
        return;
      }
      const read = db.transaction(THREADS, 'readonly');
      const records = await requestResult<ThreadRecord[]>(
        read.objectStore(THREADS).index('notebookPath').getAll(fromPath)
      );
      if (records.length === 0) {
        return;
      }
      const transaction = db.transaction(THREADS, 'readwrite');
      const threads = transaction.objectStore(THREADS);
      for (const record of records) {
        threads.put({ ...record, notebookPath: toPath });
      }
      await transactionDone(transaction);
    };
    this._writeChain = this._writeChain.then(write, write);
    await this._writeChain;
  }

  async delete(id: string): Promise<void> {
    const remove = async (): Promise<void> => {
      const db = await this._database();
      if (!db || this._fallback) {
        this._memoryThreads.delete(id);
        this._memoryPayloads.delete(id);
        return;
      }
      const transaction = db.transaction([THREADS, PAYLOADS], 'readwrite');
      transaction.objectStore(THREADS).delete(id);
      transaction.objectStore(PAYLOADS).delete(id);
      await transactionDone(transaction);
    };
    this._writeChain = this._writeChain.then(remove, remove);
    await this._writeChain;
  }

  activeId(notebookPath: string): string | null {
    try {
      return window.localStorage.getItem(ACTIVE_PREFIX + notebookPath);
    } catch {
      return null;
    }
  }

  setActiveId(notebookPath: string, id: string | null): void {
    try {
      if (id) {
        window.localStorage.setItem(ACTIVE_PREFIX + notebookPath, id);
      } else {
        window.localStorage.removeItem(ACTIVE_PREFIX + notebookPath);
      }
    } catch {
      // Storage may be unavailable; the in-memory active id still works.
    }
  }
}
