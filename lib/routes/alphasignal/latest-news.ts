import { type Data, type DataItem, type Route, ViewType } from '@/types';
import ofetch from '@/utils/ofetch';
import { parseDate } from '@/utils/parse-date';

const rootUrl = 'https://alphasignal.ai';
const currentUrl = `${rootUrl}/news`;
const apiUrl = `${rootUrl}/api-proxy/api/feed`;

interface FeedItem {
    news_id: string;
    slug?: string;
    title: string;
    subtitle?: string;
    app_path?: string;
    content_type?: string;
    publish_time?: string;
    alphasignal_image?: string;
    video_url?: string | null;
    author?: {
        name?: string;
    };
    regular_categories?: string[];
    advanced_categories?: string[];
}

interface FeedResponse {
    success: boolean;
    data?: FeedItem[];
}

const parseFeedItem = (item: FeedItem): DataItem => {
    const categories = [...(item.regular_categories ?? []), ...(item.advanced_categories ?? []), ...(item.content_type ? [item.content_type] : [])];
    const path = item.app_path ?? `/${item.content_type ?? 'news'}/${item.slug ?? item.news_id}`;

    return {
        title: item.title,
        link: new URL(path, rootUrl).href,
        description: item.subtitle,
        pubDate: item.publish_time ? parseDate(item.publish_time) : undefined,
        author: item.author?.name,
        category: [...new Set(categories)],
        guid: item.news_id,
        image: item.alphasignal_image,
        enclosure_url: item.video_url ?? undefined,
        enclosure_type: item.video_url ? 'video/mp4' : undefined,
    };
};

export const handler = async (): Promise<Data> => {
    const response = await ofetch<FeedResponse>(apiUrl, {
        query: {
            sort: 'latest',
            range: 'all',
            limit: 12,
        },
    });

    if (!response.success || !response.data) {
        throw new Error('AlphaSignal feed API returned an invalid response.');
    }

    return {
        title: 'AlphaSignal - Latest News',
        description: 'The Best of Machine Learning, Summarized by AI.',
        link: currentUrl,
        item: response.data.map(parseFeedItem),
    };
};

export const route: Route = {
    path: '/latest-news',
    name: 'Latest News',
    url: 'alphasignal.ai/news',
    maintainers: [],
    handler,
    example: '/alphasignal/latest-news',
    parameters: undefined,
    description: 'Get the latest AlphaSignal news, models and papers.',
    categories: ['programming'],
    features: {
        requireConfig: false,
        requirePuppeteer: false,
        antiCrawler: false,
        supportRadar: true,
        supportBT: false,
        supportPodcast: false,
        supportScihub: false,
    },
    radar: [
        {
            source: ['alphasignal.ai/news', 'alphasignal.ai/'],
            target: '/latest-news',
        },
    ],
    view: ViewType.Articles,
};
