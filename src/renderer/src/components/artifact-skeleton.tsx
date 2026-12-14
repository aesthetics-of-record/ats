export function ArtifactSkeleton({ embedded = false }: { embedded?: boolean }) {
  return (
    <div
      className={`artifact-skeleton ${embedded ? 'artifact-skeleton-embedded' : 'my-4'}`}
      role="status"
      aria-label="시각화 준비 중"
      aria-busy="true"
    >
      <div aria-hidden="true" className="artifact-skeleton-content">
        {!embedded && (
          <div className="artifact-skeleton-heading">
            <span className="artifact-skeleton-shape h-3 w-32 rounded-full" />
            <span className="artifact-skeleton-shape h-2 w-48 max-w-[70%] rounded-full opacity-55" />
          </div>
        )}
        <div className="artifact-skeleton-canvas">
          <div className="artifact-skeleton-grid" />
          <div className="artifact-skeleton-bars">
            <span style={{ height: '28%' }} />
            <span style={{ height: '46%' }} />
            <span style={{ height: '38%' }} />
            <span style={{ height: '68%' }} />
            <span style={{ height: '54%' }} />
            <span style={{ height: '80%' }} />
          </div>
        </div>
        <div className="flex justify-center gap-5 pt-5">
          <span className="artifact-skeleton-shape h-2 w-12 rounded-full" />
          <span className="artifact-skeleton-shape h-2 w-12 rounded-full" />
        </div>
      </div>
    </div>
  )
}
