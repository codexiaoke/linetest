import { expect, it } from 'vitest';
import { TICKS_PER_SECOND } from '../src/index.js';
it('通过内核入口读取契约时间单位', () => expect(TICKS_PER_SECOND).toBe(60_000));
