import type { RepositoryPreparation, ReviewSource } from '../../core/types.ts';
import { isMissingRepositoryError } from '../git-state/common.ts';
import type { ManagedRepositories } from '../managed-repositories.ts';
import { parseReviewUrl } from '../review-source.ts';

/**
 * Reads a review from the repository it was opened in. When a pull request belongs to a
 * repository that is not there, the review loads from a downloaded copy instead, and
 * `onPreparation` reports the download so the window can show why it is waiting.
 */
const readWithManagedRepository = async <T>({
  managed,
  onPreparation,
  read,
  repositoryPath,
  source,
}: {
  managed: Pick<ManagedRepositories, 'ensure'>;
  onPreparation?: (preparation: RepositoryPreparation | null) => void;
  read: (repositoryPath: string) => Promise<T>;
  repositoryPath: string;
  source?: ReviewSource;
}): Promise<T> => {
  if (source?.type !== 'pull-request') return read(repositoryPath);
  try {
    return await read(repositoryPath);
  } catch (error) {
    const review = isMissingRepositoryError(error) ? parseReviewUrl(source.url) : null;
    if (!review) throw error;
    try {
      const managedPath = await managed.ensure(review, (preparation) =>
        onPreparation?.(preparation),
      );
      onPreparation?.({ repository: review.projectPath, stage: 'opening' });
      return await read(managedPath);
    } finally {
      onPreparation?.(null);
    }
  }
};

export { readWithManagedRepository };
