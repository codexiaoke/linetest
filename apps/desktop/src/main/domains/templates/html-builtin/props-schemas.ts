import {
  VariableReferenceSchema,
  type BuiltinHtmlTemplateId,
  type TemplatePropField,
} from '@linetest/contracts';
import { z } from 'zod';

import { fields } from './fields.js';
export { fields };

const textOrVar = (min: number, max: number) =>
  z.string().trim().min(min).max(max).or(VariableReferenceSchema);

const cardObjectSchema = z.strictObject({
  label: textOrVar(1, 16),
  value: textOrVar(1, 16),
  detail: textOrVar(1, 20),
});

const metricObjectSchema = z.strictObject({
  name: textOrVar(1, 16),
  value: textOrVar(1, 16),
  ratio: z.number().min(0).max(1).or(VariableReferenceSchema).optional(),
});

const pointObjectSchema = z.strictObject({
  text: textOrVar(1, 28),
  detail: textOrVar(0, 32).optional(),
  highlight: z.boolean().optional(),
});

const stepObjectSchema = z.strictObject({
  title: textOrVar(1, 20),
  detail: textOrVar(0, 28).optional(),
});

function pipeListItem(count: 2 | 3) {
  return z
    .string()
    .trim()
    .min(1)
    .refine((value) => {
      const parts = value.split('|');
      return (
        parts.length === count && parts.every((part) => part.trim().length > 0 && part.length <= 20)
      );
    }, `请用 | 分隔 ${count} 个非空字段，每段最多 20 个字`);
}

function plainListItem(maxLen: number) {
  return z.string().trim().min(1).max(maxLen, `每项最多 ${maxLen} 个字`);
}

function normalizePlacementAlias(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  return raw.trim().replaceAll('-', '_');
}

function arrayFieldSchema(field: TemplatePropField) {
  const { key, min = 0, max = 1, defaultValue } = field;
  if (key === 'cards') {
    const defaults = z.array(cardObjectSchema).parse(defaultValue ?? []);
    return z
      .array(z.union([cardObjectSchema, pipeListItem(3), VariableReferenceSchema]))
      .min(min)
      .max(max)
      .default(() => defaults.map((entry) => ({ ...entry })));
  }
  if (key === 'metrics') {
    const defaults = z.array(metricObjectSchema).parse(defaultValue ?? []);
    return z
      .array(z.union([metricObjectSchema, pipeListItem(2), VariableReferenceSchema]))
      .min(min)
      .max(max)
      .default(() => defaults.map((entry) => ({ ...entry })));
  }
  const defaults = Array.isArray(defaultValue)
    ? defaultValue.filter((entry): entry is string => typeof entry === 'string')
    : [];
  const item =
    key === 'points'
      ? z.union([plainListItem(28), pointObjectSchema, VariableReferenceSchema])
      : key === 'steps'
        ? z.union([plainListItem(20), stepObjectSchema, VariableReferenceSchema])
        : z.union([plainListItem(26), VariableReferenceSchema]);
  return z
    .array(item)
    .min(min)
    .max(max)
    .default(() => [...defaults]);
}

function fieldSchema(field: TemplatePropField) {
  const { type, options, min = 0, max = 1, key, defaultValue } = field;
  if (type === 'enum') {
    const base = z.enum(options ?? []).default(String(defaultValue));
    return key === 'placement' ? z.preprocess(normalizePlacementAlias, base) : base;
  }
  if (type === 'boolean') return z.boolean().default(Boolean(defaultValue));
  if (type === 'string_list' || type === 'object_list') return arrayFieldSchema(field);
  if (type === 'number') {
    return z.int().min(min).max(max).or(VariableReferenceSchema).default(Number(defaultValue));
  }
  return z
    .string()
    .trim()
    .min(min)
    .max(max)
    .or(VariableReferenceSchema)
    .default(String(defaultValue));
}

export function propsSchema(id: BuiltinHtmlTemplateId) {
  const shape = Object.fromEntries(fields[id].map((field) => [field.key, fieldSchema(field)]));
  return z
    .strictObject(shape)
    .refine(
      ({ items, activeIndex }) =>
        typeof activeIndex !== 'number' || !Array.isArray(items) || activeIndex < items.length,
      { path: ['activeIndex'], message: '目标行超出设置项范围' },
    );
}
