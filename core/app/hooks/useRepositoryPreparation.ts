import { useEffect, useState } from 'react';
import type { RepositoryPreparation } from '../../types.ts';

/** The repository download this window is waiting for, if any. */
export function useRepositoryPreparation() {
  const [preparation, setPreparation] = useState<RepositoryPreparation | null>(null);

  useEffect(() => {
    let active = true;
    let heardUpdate = false;
    const unsubscribe = window.codophon.onRepositoryPreparation((next) => {
      heardUpdate = true;
      if (active) {
        setPreparation(next);
      }
    });
    // The download can start before this window is listening, so ask for where it is now.
    window.codophon.getRepositoryPreparation().then(
      (current) => {
        if (active && !heardUpdate) {
          setPreparation(current);
        }
      },
      () => {},
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return preparation;
}
