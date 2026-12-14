import { Script } from 'node:vm'
import { transform } from 'sucrase'
import { ARTIFACT_BINDINGS, type ArtifactOptions } from '../shared/artifact-runtime.ts'
import { MAX_ARTIFACT_LENGTH } from '../shared/visualization.ts'

export function artifactOptions(value: unknown): ArtifactOptions {
  if (value === undefined) return { kind: 'html', theme: 'light' }
  if (!value || typeof value !== 'object') throw new Error('잘못된 시각화 설정입니다.')
  const o = value as ArtifactOptions
  if (!['html', 'react'].includes(o.kind) || !['light', 'dark'].includes(o.theme))
    throw new Error('지원하지 않는 시각화 설정입니다.')
  return { kind: o.kind, theme: o.theme }
}
export function compileArtifact(source: unknown, options: ArtifactOptions): string {
  if (typeof source !== 'string' || !source.trim() || source.length > MAX_ARTIFACT_LENGTH)
    throw new Error('시각화는 500,000자 이내여야 합니다.')
  if (options.kind === 'html') return source
  if (source.length > 150_000) throw new Error('React 시각화 코드는 150,000자 이내여야 합니다.')
  const compiled = transform(source, {
    transforms: ['jsx'],
    production: true,
    jsxRuntime: 'classic',
    disableESTransforms: true,
  }).code
  const script = `try { (() => { "use strict"; const { ${ARTIFACT_BINDINGS.join(', ')} } = globalThis.ATS;\n${compiled}\nif (typeof App !== 'function') throw new Error('App 컴포넌트를 정의해 주세요.'); globalThis.ATS.mount(App); })(); } catch(error) { globalThis.ATS.fail(String(error.message || error)); }`
  // Parse only. Never execute generated JavaScript in Electron main or Node.
  new Script(script, { filename: 'generated-artifact.js' })
  return `<div id="root"></div><script src="ats-artifact://runtime/runtime.js"></script><script>${script.replace(/<\/script/gi, '<\\/script')}</script>`
}

export function artifactDocument(body: string, theme: 'light' | 'dark'): string {
  return `<!doctype html><html class="${theme === 'dark' ? 'dark' : ''}" style="color-scheme:${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="ats-artifact://runtime/runtime.css"></head><body>${body}<script>
  addEventListener('message',function(event){if(event.source!==parent||event.data?.type!=='ats-theme'||!['light','dark'].includes(event.data.theme))return;document.documentElement.classList.toggle('dark',event.data.theme==='dark');document.documentElement.style.colorScheme=event.data.theme;});
  document.addEventListener('click',function(event){const link=event.target.closest?.('a[href]');if(!link)return;event.preventDefault();if(event.isTrusted)parent.postMessage({type:'ats-open-link',url:link.href},'*');});
</script></body></html>`
}
