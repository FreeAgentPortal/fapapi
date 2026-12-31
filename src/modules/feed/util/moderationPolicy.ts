export const reviewBatchSize = 10;
export const reportPolicy = { windowMinutes: 60, priorityAt: 3, hideAt: 5 } as const;
export type Moderator = { moderatorId: string; moderatorName?: string };
export type Target = { id: string; comment: boolean };
