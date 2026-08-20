import type { CustomQuickAction } from '@/types/agent';
import type { SelectionAction } from '@/features/editor/lib/selection-actions';

/** 项目级自定义指令 -> 选区快捷动作：与内置 SELECTION_ACTIONS 同形状，供调用点拼接展示 */
export function toSelectionAction(action: CustomQuickAction): SelectionAction {
  return {
    id: `custom:${action.id}`,
    label: action.label,
    hint: '项目自定义指令',
    needsSelection: action.needsSelection,
    surface: ['bubble', 'palette'],
    prompt: action.prompt,
  };
}
