// D-100 (Akshay items 32 and 34): the machine bar's folding order into "More", and the selector that finds the same
// control in the Builder's right panel after it is drawn again (scroll position and focus kept).
import { describe, it, expect } from 'vitest';
import { foldOrder, BAR_FOLD_ORDER } from '../src/entries/renderer';
import { controlSelector } from '../src/builder/builder';

const btn = (cls: string) => ({ cls, classList: { contains: (c: string) => cls.split(' ').includes(c) } });
const el = (tag: string, attrs: Record<string, string>) => ({ tagName: tag.toUpperCase(), attributes: Object.entries(attrs).map(([name, value]) => ({ name, value })) });

describe('foldOrder', () => {
  it('folds Create playbook first and Trends last, whatever the bar order', () => {
    const bar = ['dbb-rbtn dbb-ran', 'dbb-rbtn dbb-rstops', 'dbb-rbtn dbb-rtk locked', 'dbb-rbtn dbb-rpb', 'dbb-rbtn dbb-redit'].map(btn);
    expect(foldOrder(bar).map((b) => b.cls.split(' ')[1])).toEqual(BAR_FOLD_ORDER);
    expect(BAR_FOLD_ORDER[BAR_FOLD_ORDER.length - 1]).toBe('dbb-ran');
  });
  it('keeps the buttons that are there (a viewer: Trends and Stops) and puts an unknown button first', () => {
    expect(foldOrder(['dbb-rbtn dbb-ran', 'dbb-rbtn dbb-rstops'].map(btn)).map((b) => b.cls)).toEqual(['dbb-rbtn dbb-rstops', 'dbb-rbtn dbb-ran']);
    expect(foldOrder(['dbb-rbtn dbb-ran', 'dbb-rbtn dbb-new'].map(btn))[0].cls).toBe('dbb-rbtn dbb-new');
  });
});

describe('controlSelector', () => {
  it('finds a segment button by field and value, an input by its field', () => {
    expect(controlSelector(el('button', { 'data-seg': 'shadow', 'data-v': 'soft', class: 'on' }))).toBe('button[data-seg="shadow"][data-v="soft"]');
    expect(controlSelector(el('input', { type: 'color', 'data-st': 'borderColor' }))).toBe('input[type="color"][data-st="borderColor"]');
    expect(controlSelector(el('button', { 'data-treset': '' }))).toBe('button[data-treset]');
  });
  it('gives up on a control with nothing to go by, and escapes quotes', () => {
    expect(controlSelector(el('button', { class: 'dbb-btn' }))).toBeNull();
    expect(controlSelector(el('input', { type: 'text' }))).toBeNull();
    expect(controlSelector(el('button', { 'data-v': 'a"b' }))).toBe('button[data-v="a\\"b"]');
  });
});
