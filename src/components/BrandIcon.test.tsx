import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BrandIcon, hasMcpGlyph, initials } from './BrandIcon';
import { BUILTIN_ADAPTERS, CUSTOM_CLI_PRESETS } from '../lib/agents';
import { MCP_PRESETS } from '../lib/integrations';
import { MEDIA_TOOLS } from '../lib/outputs';

function tile(element: React.JSX.Element): HTMLElement {
  const { container } = render(element);
  const span = container.querySelector('.brand-icon');
  if (!(span instanceof HTMLElement)) throw new Error('no tile');
  return span;
}

describe('BrandIcon', () => {
  it('draws every MCP setup as a glyph, a line icon or its initials', () => {
    for (const preset of MCP_PRESETS) {
      const icon = tile(<BrandIcon kind="mcp" id={preset.id} name={preset.name} />);
      const drawn =
        icon.querySelector('svg path') !== null ||
        (icon.querySelector('.brand-icon-mark')?.textContent ?? '') !== '';
      expect(drawn, preset.id).toBe(true);
      // Decorative: the text beside it names the app.
      expect(icon).toHaveAttribute('aria-hidden', 'true');
    }
  });

  it('only claims glyphs for real setups', () => {
    const ids = new Set(MCP_PRESETS.map((preset) => preset.id));
    const glyphs = MCP_PRESETS.filter((preset) => hasMcpGlyph(preset.id));
    // Most setups carry their brand; the rest get initials, never a wrong logo.
    expect(glyphs.length).toBeGreaterThan(MCP_PRESETS.length / 2);
    expect(hasMcpGlyph('not-a-setup')).toBe(false);
    for (const preset of glyphs) expect(ids.has(preset.id)).toBe(true);
  });

  it('gives every AI CLI and local tool a tile', () => {
    const ids = [
      ...BUILTIN_ADAPTERS,
      ...CUSTOM_CLI_PRESETS.map((preset) => preset.id),
      ...MEDIA_TOOLS.map((tool) => tool.id),
      'git',
      'gh',
      'custom',
    ];
    for (const id of ids) {
      const icon = tile(<BrandIcon kind="cli" id={id} name={id} />);
      expect(icon.textContent !== '' || icon.querySelector('svg') !== null, id).toBe(
        true,
      );
    }
  });

  it('picks dark ink on light brand colours', () => {
    // GitHub's colour is near black; Mermaid's bright pink reads better with dark ink.
    expect(tile(<BrandIcon kind="mcp" id="github" name="GitHub" />)).not.toHaveClass(
      'is-light',
    );
    expect(tile(<BrandIcon kind="mcp" id="mermaid" name="Mermaid" />)).toHaveClass(
      'is-light',
    );
  });

  it('sizes the tile from one variable', () => {
    const icon = tile(<BrandIcon kind="mcp" id="slack" name="Slack" size={48} />);
    expect(icon.style.getPropertyValue('--brand-size')).toBe('48px');
    expect(icon.style.getPropertyValue('--brand')).toBe('#4A154B');
  });

  it('shortens names to at most two initials', () => {
    expect(initials('GitHub')).toBe('GH');
    expect(initials('slack')).toBe('S');
    expect(initials('Open Meteo Weather')).toBe('OM');
  });
});
