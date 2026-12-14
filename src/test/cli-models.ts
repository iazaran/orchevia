import type { ToolStatus } from '../lib/workflow';

export const codexTool: ToolStatus = {
  id: 'codex',
  displayName: 'Codex',
  installed: true,
  catalog: {
    signedIn: true,
    models: [
      {
        id: 'gpt-6.3-astra',
        label: 'GPT-6.3-Astra',
        isDefault: true,
        defaultEffort: 'medium',
        efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'].map(
          (value) => ({
            value,
            description: value === 'high' ? 'Depth for complex tasks' : '',
          }),
        ),
      },
      {
        id: 'gpt-6.2-sol',
        label: 'Sol',
        isDefault: false,
        efforts: [{ value: 'low', description: 'Quick' }],
      },
    ],
  },
};
export const claudeTool: ToolStatus = {
  id: 'claude',
  displayName: 'Claude Code',
  installed: true,
  catalog: {
    signedIn: true,
    models: ['opus', 'fable', 'sonnet', 'haiku'].map((id) => ({
      id,
      label: id,
      isDefault: id === 'opus',
      defaultEffort: 'high',
      efforts: (id === 'haiku' ? [] : ['low', 'medium', 'high', 'max']).map((value) => ({
        value,
        description: '',
      })),
    })),
  },
};
