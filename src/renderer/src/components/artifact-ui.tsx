import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { UIElement, UISpec } from '../../../shared/artifact-ui'
import {
  Chart,
  DashboardGrid,
  DataTable,
  MetricCard,
  SourceList,
  StatusBadge,
  toneClass,
} from './artifact-components'
import { usePreview } from './preview-context'

function Element({
  node,
  path,
  onOpen,
}: {
  node: UIElement
  path: string
  onOpen: (url: string) => void
}) {
  const children =
    'children' in node
      ? node.children.map((child, position) => (
          <Element
            // biome-ignore lint/suspicious/noArrayIndexKey: Immutable snapshot paths; source changes remount the artifact.
            key={`${path}/${position}`}
            path={`${path}/${position}`}
            node={child}
            onOpen={onOpen}
          />
        ))
      : null
  switch (node.type) {
    case 'stack':
      return <div className="space-y-4">{children}</div>
    case 'grid':
      return <DashboardGrid columns={node.columns ?? 2}>{children}</DashboardGrid>
    case 'card':
      return (
        <Card>
          {(node.title || node.description) && (
            <CardHeader>
              {node.title && <CardTitle>{node.title}</CardTitle>}
              {node.description && <CardDescription>{node.description}</CardDescription>}
            </CardHeader>
          )}
          <CardContent className="space-y-4">{children}</CardContent>
        </Card>
      )
    case 'text':
      return (
        <p className={`whitespace-pre-wrap text-sm leading-6 ${toneClass[node.tone ?? 'default']}`}>
          {node.text}
        </p>
      )
    case 'metric':
      return (
        <MetricCard label={node.label} value={node.value} detail={node.detail} tone={node.tone} />
      )
    case 'badge':
      return <StatusBadge tone={node.tone}>{node.text}</StatusBadge>
    case 'tabs':
      return (
        <Tabs defaultValue="0">
          <TabsList className="max-w-full overflow-x-auto overflow-y-hidden">
            {node.tabs.map((tab, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: Tabs are immutable within this snapshot.
              <TabsTrigger key={`${path}/${i}`} value={String(i)}>
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>
          {node.tabs.map((tab, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: Tabs are immutable within this snapshot.
            <TabsContent key={`${path}/${i}`} value={String(i)} className="pt-3">
              <Element node={tab.content} path={`${path}/${i}`} onOpen={onOpen} />
            </TabsContent>
          ))}
        </Tabs>
      )
    case 'table':
      return <DataTable columns={node.columns} rows={node.rows} />
    case 'chart':
      return <Chart spec={node.spec} />
    case 'sources':
      return <SourceList items={node.items} onOpen={onOpen} />
    case 'separator':
      return <Separator />
  }
}
export function ArtifactUI({ spec }: { spec: UISpec }) {
  const { open } = usePreview()
  return (
    <div className="artifact-ui px-5 pb-5">
      <Element node={spec.body} path="root" onOpen={(url) => open({ kind: 'web', url })} />
    </div>
  )
}
