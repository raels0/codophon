import './RepositoryPreparationPanel.css';
import type { RepositoryPreparation } from '../../types.ts';

export function RepositoryPreparationPanel({
  preparation,
}: {
  preparation: RepositoryPreparation;
}) {
  const downloading = preparation.stage === 'downloading';
  const { percent } = preparation;

  return (
    <div className="repository-preparation">
      <div aria-live="polite" role="status">
        <h1 className="repository-preparation-title">
          {downloading ? 'Downloading' : 'Opening'} {preparation.repository}
        </h1>
      </div>
      {downloading ? (
        <>
          <p className="repository-preparation-step">
            {preparation.label ?? 'Connecting'}
            {percent == null ? '…' : ` ${percent}%`}
          </p>
          {percent == null ? null : (
            <progress aria-label={preparation.label} max={100} value={percent} />
          )}
          <p className="repository-preparation-note">
            This repository isn’t on this computer yet. Codophon is downloading its history without
            file contents, so a large repository can take a few minutes the first time. It’s kept
            for next time.
          </p>
        </>
      ) : (
        <p className="repository-preparation-step">Fetching the pull request’s changes…</p>
      )}
    </div>
  );
}
