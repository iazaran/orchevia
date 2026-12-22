import { describe, expect, it } from 'vitest';
import { isFullPath, joinPath } from './paths';

describe('paths', () => {
  it('knows full paths of each system', () => {
    for (const path of ['/work', 'C:\\work', 'd:/work', '\\\\server\\work'])
      expect(isFullPath(path), path).toBe(true);
    for (const path of ['', 'work', './work', '~/work', 'C:work', '\\work'])
      expect(isFullPath(path), path).toBe(false);
  });

  it('joins with the separator of the folder', () => {
    expect(joinPath('/work/', 'a.md')).toBe('/work/a.md');
    expect(joinPath('/', 'a.md')).toBe('/a.md');
    expect(joinPath('C:\\work\\', 'a.md')).toBe('C:\\work\\a.md');
    expect(joinPath('C:\\', 'a.md')).toBe('C:\\a.md');
    expect(joinPath('C:/work', 'a.md')).toBe('C:/work/a.md');
    expect(joinPath('/a\\b', 'c')).toBe('/a\\b/c');
  });
});
