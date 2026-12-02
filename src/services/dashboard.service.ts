import type { DashboardRepository, DashboardSummary } from '../types/dashboard.types.js';

export class DashboardService {
  constructor(
    private readonly repository: DashboardRepository,
    private readonly now: () => Date = () => new Date(),
  ) {}

  summary(): Promise<DashboardSummary> {
    return this.repository.summary(this.now());
  }
}
