/** The one helper Ponder's stores take from `@ponder/common`, which is not published: runs the tasks one by one. */
export const createQueue = ({ worker }: { worker: (task: unknown) => Promise<unknown> }) => {
  let last: Promise<unknown> = Promise.resolve();
  return {
    add: (task: unknown) => {
      const result = last.then(() => worker(task));
      last = result.catch(() => {});
      return result;
    },
  };
};
