import * as vscode from 'vscode';
import { message, record } from '../core/model';
import { t } from '../core/localization';
import { expand } from './expand';
import { getTemplate, listTemplates, loadLibrary } from './library';

export function registerTemplateTools(context: vscode.ExtensionContext, requireTrust: () => void) {
    const library = () => loadLibrary(context.asAbsolutePath('templates'));
    const result = (value: unknown) =>
        new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(JSON.stringify(value))]);
    async function invoke(input: unknown, mode: 'list' | 'get' | 'expand') {
        try {
            requireTrust();
            const templates = await library();
            if (mode === 'list') return result(listTemplates(templates, input));
            if (
                !record(input) ||
                Object.keys(input).some((key) => key !== 'id' && !(mode === 'expand' && key === 'values'))
            )
                throw new Error(t('Invalid template request.'));
            const template = getTemplate(templates, input.id);
            if (mode === 'get') {
                return result(Object.fromEntries(Object.entries(template).filter(([key]) => key !== 'recipe')));
            }
            return result({
                id: template.id,
                category: template.category,
                source: template.source,
                ...expand(
                    template,
                    Object.hasOwn(input, 'values') ? input.values : {},
                    vscode.env.language.startsWith('ru') ? 'ru' : 'en',
                ),
            });
        } catch (error) {
            return result({ errors: [message(error)] });
        }
    }
    context.subscriptions.push(
        vscode.lm.registerTool<unknown>('cadcam_list_templates', { invoke: ({ input }) => invoke(input, 'list') }),
        vscode.lm.registerTool<unknown>('cadcam_get_template', { invoke: ({ input }) => invoke(input, 'get') }),
        vscode.lm.registerTool<unknown>('cadcam_expand_template', { invoke: ({ input }) => invoke(input, 'expand') }),
    );
}
