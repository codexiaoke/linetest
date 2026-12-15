import {
  WorkDocumentSchema,
  type ModificationCard,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { executeWorkCommand, type CommandOptions } from '../commands/command-executor.js';
import { acceptModificationCard } from './modification-cards.js';

/** 每次编辑返回一个新历史；对外提供快照副本，调用方不能改写旧版本或撤销栈。 */
export class WorkHistoryEngine {
  readonly #work: WorkDocument;
  #undo: readonly WorkDocument[] = [];
  #redo: readonly WorkDocument[] = [];

  constructor(work: WorkDocument) {
    this.#work = WorkDocumentSchema.parse(work);
  }
  get baseWork(): WorkDocument {
    return WorkDocumentSchema.parse(this.#work);
  }
  get undoStack(): readonly WorkDocument[] {
    return this.#undo.map((work) => WorkDocumentSchema.parse(work));
  }
  get redoStack(): readonly WorkDocument[] {
    return this.#redo.map((work) => WorkDocumentSchema.parse(work));
  }

  #next(work: WorkDocument, undo: readonly WorkDocument[], redo: readonly WorkDocument[]) {
    const next = new WorkHistoryEngine(work);
    next.#undo = undo;
    next.#redo = redo;
    return next;
  }

  /** 编辑成功后才写入一步历史；从已撤销的位置继续编辑会切断旧重做分支。 */
  execute(command: WorkCommand, options?: CommandOptions): WorkHistoryEngine {
    return this.#next(
      executeWorkCommand(this.#work, command, options),
      [...this.#undo, this.#work],
      [],
    );
  }

  /** 同一卡中的多个命令共同形成一个撤销步，任何一条失败都保留原历史。 */
  acceptCard(
    card: ModificationCard,
    promotedScenePaths?: Readonly<Record<string, string>>,
  ): WorkHistoryEngine {
    return this.#next(
      acceptModificationCard(this.#work, card, promotedScenePaths),
      [...this.#undo, this.#work],
      [],
    );
  }

  /** 无可撤销的编辑时原样返回。 */
  undo(): WorkHistoryEngine {
    const previous = this.#undo.at(-1);
    return previous
      ? this.#next(previous, this.#undo.slice(0, -1), [...this.#redo, this.#work])
      : this;
  }

  /** 无可重做的编辑时原样返回。 */
  redo(): WorkHistoryEngine {
    const next = this.#redo.at(-1);
    return next ? this.#next(next, [...this.#undo, this.#work], this.#redo.slice(0, -1)) : this;
  }

  /** 恢复独立快照时清空两侧历史，防止跨作品重放命令。 */
  reset(snapshot: WorkDocument): WorkHistoryEngine {
    return new WorkHistoryEngine(snapshot);
  }
}
