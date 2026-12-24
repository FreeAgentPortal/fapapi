import { CRUDHandler, PaginationOptions } from '../../../utils/baseCRUD';
import SearchReport, { ISearchReport } from '../models/SearchReport';
import { AthleteModel } from '../../profiles/athlete/models/AthleteModel';

// A profile can be marked after a report was generated. Filter both arrays
// on read without altering historical scores or the order of matches.
async function excludeTestAccounts(reports: Pick<ISearchReport, 'results' | 'scoredResults'>[]) {
  const ids = reports.flatMap(report => [
    ...(report.results ?? []),
    ...(report.scoredResults ?? []).map(item => item.athlete),
  ]);
  if (!ids.length) return;
  const hidden = await AthleteModel.distinct('_id', { _id: { $in: ids }, isTestAccount: true });
  if (!hidden.length) return;
  const excluded = new Set(hidden.map(String));
  for (const report of reports) {
    report.results = (report.results ?? []).filter(id => !excluded.has(String(id)));
    report.scoredResults = (report.scoredResults ?? []).filter(item => !excluded.has(String(item.athlete)));
  }
}

export class ReportHandler extends CRUDHandler<ISearchReport> {
  constructor() {
    super(SearchReport);
  }

  async fetchScoped(id: string, scope: object): Promise<any | null> {
    const report = await this.Schema.findOne({ _id: id, ...scope }).lean();
    if (!report) return null;
    await excludeTestAccounts([report]);
    return this.Schema.populate(report, [
      {
        path: 'searchPreference',
        select: '_id name description ageRange positions performanceMetrics',
        options: { lean: true },
      },
      {
        path: 'scoredResults.athlete',
        select: '_id fullName birthdate positions profileImageUrl diamondRating',
        options: { lean: true },
      },
    ]);
  }

  async fetchAll(options: PaginationOptions): Promise<{ entries: ISearchReport[]; metadata: any[] }[]> {
    const pages = await this.Schema.aggregate<{ entries: ISearchReport[]; metadata: any[] }>([
      {
        $match: {
          $and: [...options.filters],
          ...(options.query.length > 0 && { $or: options.query }),
        },
      },
      {
        $sort: options.sort,
      },
      {
        $facet: {
          metadata: [{ $count: 'totalCount' }, { $addFields: { page: options.page, limit: options.limit } }],
          entries: [
            { $skip: (options.page - 1) * options.limit },
            { $limit: options.limit },
            {
              $lookup: {
                from: 'searchpreferences',
                localField: 'searchPreference',
                foreignField: '_id',
                as: 'searchPreference',
                pipeline: [
                  {
                    $project: {
                      _id: 1,
                      name: 1,
                    },
                  },
                ],
              },
            },
            {
              $unwind: {
                path: '$searchPreference',
                preserveNullAndEmptyArrays: true,
              },
            },
          ],
        },
      },
    ]);
    await excludeTestAccounts(pages.flatMap(page => page.entries));
    return pages;
  }
}
