import { AIMessage } from '@langchain/core/messages';
import { rawCalls } from '../agent-kit/create-agent-graph';
import { PROVIDER_TOOL_CALLS } from '../gateway-chat-model';
import { toConversation } from '@infrastructure/driven-adapters/supabase/supabase-qa-agent-conversation.adapter';
import { describeDraft, draftAfterValidation, draftContext, resolveDraftArgs, withDraftCalls } from './qa-agent-draft';
import type { QaAutomationDraft } from './qa-agent.models';

const R = 'ms_maintenance_test/SAF_ms_maintenance';
const draft: QaAutomationDraft = {
  huId: 7952558,
  files: [
    { path: `${R}/src/test/resources/features/a.feature`, content: 'Feature: A' },
    { path: `${R}/src/main/java/x/tasks/T.java`, content: 'class T {}' },
  ],
  validation: { ok: false, errors: ['T.java: falla'] },
  updatedAt: '2026-12-18T00:00:00Z',
};

describe('Agente de QA · borrador de automatización', () => {
  it('sin files usa el borrador; con from_draft reemplaza, agrega y quita por ruta', () => {
    const all = resolveDraftArgs({}, draft);
    expect((all['files'] as unknown[]).length).toBe(2);
    expect(all['hu_id']).toBe(7952558);
    const patched = resolveDraftArgs(
      {
        from_draft: true,
        files: [
          { path: 'src/main/java/x/tasks/T.java', content: 'class T { int x; }' },
          { path: 'src/main/java/x/tasks/N.java', content: 'class N {}' },
        ],
        remove_paths: ['src/test/resources/features/a.feature'],
      },
      draft,
    );
    expect(patched['from_draft']).toBeUndefined();
    expect(patched['files']).toEqual([
      { path: 'src/main/java/x/tasks/T.java', content: 'class T { int x; }' },
      { path: 'src/main/java/x/tasks/N.java', content: 'class N {}' },
    ]);
    // Con files completos y sin from_draft, se usan tal cual.
    const own = resolveDraftArgs({ files: [{ path: 'p.java', content: 'c' }] }, draft);
    expect(own['files']).toEqual([{ path: 'p.java', content: 'c' }]);
  });

  it('reescribe las llamadas antes de aprobar o ejecutar (mismos argumentos en la tarjeta y el commit)', () => {
    const reply = new AIMessage({
      content: '',
      additional_kwargs: {
        [PROVIDER_TOOL_CALLS]: [
          {
            id: '1',
            type: 'function',
            function: { name: 'commit_automation', arguments: '{"branch":"feature/7952558_X","message":"m"}' },
          },
          { id: '2', type: 'function', function: { name: 'read_automation_file', arguments: '{"file":"a"}' } },
        ],
      },
    });
    const calls = rawCalls(withDraftCalls(reply, draft));
    expect(JSON.parse(calls[0].function.arguments).files.length).toBe(2);
    expect(calls[1].function.arguments).toBe('{"file":"a"}');
  });

  it('guarda el resultado de la validación y lo muestra al recuperar', () => {
    const saved = draftAfterValidation(
      { hu_id: 7952558, files: draft.files },
      '❌ La automatización NO pasa la validación previa.\nErrores (corrígelos antes de subir):\n- T.java: usa X.y, que no existe',
    )!;
    expect(saved.validation).toEqual({ ok: false, errors: ['T.java: usa X.y, que no existe'] });
    expect(
      draftAfterValidation({ files: draft.files }, '✅ La automatización pasa la validación previa.')!.validation!.ok,
    ).toBeTrue();
    expect(describeDraft(saved)).toContain('class T {}');
    expect(describeDraft(saved, 'src/main/java/x/tasks/T.java')).not.toContain('Feature: A');
    expect(draftContext(saved)).toContain('get_automation_draft');
    expect(describeDraft(undefined)).toContain('No hay borrador');
  });

  it('el borrador sobrevive a recargar la conversación de la BD', () => {
    const conv = toConversation({
      id: 'c',
      title: 't',
      messages: [],
      updated_at: 'x',
      context: { facts: [], domains: ['automatizacion'], automationDraft: draft },
    });
    expect(conv.context.automationDraft?.files.length).toBe(2);
    const broken = toConversation({
      id: 'c',
      title: 't',
      messages: [],
      updated_at: 'x',
      context: { automationDraft: { files: 'x' } },
    });
    expect(broken.context.automationDraft).toBeUndefined();
  });
});
