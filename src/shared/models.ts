import type { SessionConfigOption } from '@agentclientprotocol/sdk'

export interface ModelConfig {
  id: string
  name: string
  category: 'model' | 'model_config' | 'thought_level'
  currentValue: string
  options: { value: string; name: string; description?: string; group?: string }[]
}
export interface SessionDetails {
  sessionId: string
  model?: string
  modelOptions?: ModelConfig[]
}

export function modelOptions(options?: SessionConfigOption[] | null): ModelConfig[] {
  return (options ?? []).flatMap((option) => {
    const category = option.category ?? (option.id === 'model' ? 'model' : undefined)
    if (
      option.type !== 'select' ||
      !['model', 'model_config', 'thought_level'].includes(category ?? '')
    )
      return []
    return [
      {
        id: option.id,
        name: option.name,
        category: category as ModelConfig['category'],
        currentValue: option.currentValue,
        options: option.options.flatMap((value) =>
          'group' in value
            ? value.options.map((item) => ({
                value: item.value,
                name: item.name,
                description: item.description ?? undefined,
                group: value.name,
              }))
            : [
                {
                  value: value.value,
                  name: value.name,
                  description: value.description ?? undefined,
                },
              ],
        ),
      },
    ]
  })
}
export function sessionDetails(
  sessionId: string,
  options?: SessionConfigOption[] | null,
): SessionDetails {
  const choices = modelOptions(options)
  return {
    sessionId,
    model: choices.find((option) => option.category === 'model')?.currentValue,
    modelOptions: choices,
  }
}
