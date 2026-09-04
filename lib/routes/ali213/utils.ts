import { load } from 'cheerio';

import type { DataItem } from '@/types';
import cache from '@/utils/cache';
import ofetch from '@/utils/ofetch';
import { parseDate } from '@/utils/parse-date';
import timezone from '@/utils/timezone';

interface IdNameMap {
    type: string;
    name: string;
    navId: string;
    suffix?: string;
}

interface RecommendItem {
    label?: string;
    jumpUrl?: number | string;
    createTime?: number | string;
    pic?: string[];
    subList?: RecommendItem[];
}

interface NewsDetail {
    Content?: string;
    Title?: string;
    cover?: string;
    addtime?: string | null;
}

interface ClubThreadMainDetail {
    title?: string;
    content?: string;
    raw_content?: string;
    addtime?: string | null;
    nickname?: string;
    images?: {
        pics?: string[];
    };
}

interface ClubResponse {
    data?: {
        threadMainDetail?: ClubThreadMainDetail;
    };
}

interface SpecialArticle {
    ID?: string | number;
    Title?: string;
    PicPath?: string;
    addtime?: string | number;
}

const isExternalUrl = (value: string) => value.startsWith('http://') || value.startsWith('https://') || value.startsWith('//');

const getArticleId = (value: string) => {
    if (isExternalUrl(value)) {
        return {};
    }
    return { id: value };
};

const resolveUrl = (value: string, base?: string) => {
    if (value.startsWith('//')) {
        return `https:${value}`;
    }

    try {
        return new URL(value, base).href;
    } catch {
        return value;
    }
};

const parseAvailableDate = (value: string | number | null | undefined) => {
    if (value === null) {
        return;
    }
    if (value === undefined) {
        return;
    }
    if (value === '') {
        return;
    }

    const date = parseDate(value);
    return Number.isNaN(date.getTime()) ? undefined : date;
};

const parseChinaDate = (value: string | number | null | undefined) => {
    const date = parseAvailableDate(value);
    return date ? timezone(date, 8) : undefined;
};

const normalizeContent = (html: string) => {
    const $ = load(html);
    const content = $.root();

    content.find('a').each((_, element) => {
        if (element.attribs.href === 'javascript:void(0);') {
            element.attribs.href = '';
        }
    });
    content.find('img').each((_, element) => {
        const imageUrl = element.attribs['data-original'] || element.attribs['data-origin'] || element.attribs.sourceimageurl || element.attribs.contentimageurl || element.attribs.src;
        if (imageUrl) {
            element.attribs.src = resolveUrl(imageUrl);
        }
    });

    return content.html() ?? '';
};

export const getArticleList = async (navId: string) => {
    const response = await ofetch<{ data: { list: RecommendItem[] } }>(`https://newapi.ali213.net/app/v1/recommendList?navId=${navId}&pageNo=1&pageSize=50&lastId=0&keyword=&confirmNo=0`);

    return response.data.list;
};

export const getSpecialArticleList = async (topicId: string) => {
    const response = await ofetch<{ status: number; data: SpecialArticle[] }>(`https://api3.ali213.net/feedearn/zxztshow?id=${topicId}`, { parseResponse: JSON.parse });
    if (response.status !== 1) {
        throw new Error(`Ali213 special feed ${topicId} returned an invalid response`);
    }

    return response.data;
};

export const parseSpecialArticleList = (list: SpecialArticle[]) =>
    list
        .map((item) => {
            const id = String(item.ID ?? '');
            if (!id || !item.Title) {
                return;
            }

            const rawTimestamp = String(item.addtime ?? '');
            const timestamp = rawTimestamp ? Number(rawTimestamp) : NaN;
            const pubDate = Number.isFinite(timestamp) ? parseDate(timestamp * 1000) : undefined;
            return {
                title: item.Title,
                id,
                link: `https://3g.ali213.net/news/html/${id}.html`,
                image: item.PicPath,
                ...(pubDate && { pubDate }),
            };
        })
        .filter((item) => item !== undefined) satisfies DataItem[];

export const parseArticleList = (list: RecommendItem[]) =>
    list
        .map((item) => {
            const jumpUrl = String(item.jumpUrl ?? '');
            if (item.subList?.length || !item.label || !jumpUrl || (!isExternalUrl(jumpUrl) && !/^\d+$/.test(jumpUrl))) {
                return;
            }

            const link = isExternalUrl(jumpUrl) ? resolveUrl(jumpUrl) : `https://3g.ali213.net/news/html/${jumpUrl}.html`;
            const rawTimestamp = String(item.createTime ?? '');
            const timestamp = rawTimestamp ? Math.trunc(Number(rawTimestamp)) : NaN;
            const pubDate = Number.isNaN(timestamp) ? undefined : parseDate(timestamp * 1000);

            return {
                title: item.label,
                ...getArticleId(jumpUrl),
                link,
                image: item.pic?.[0],
                ...(pubDate && { pubDate }),
            };
        })
        .filter((item) => item !== undefined) satisfies DataItem[];

const formatNewsArticle = (item: DataItem, detail: NewsDetail) => {
    const pubDate = parseChinaDate(detail.addtime);
    return {
        ...item,
        title: detail.Title || item.title,
        description: normalizeContent(detail.Content ?? ''),
        image: detail.cover || item.image,
        ...(pubDate && { pubDate }),
    } satisfies DataItem;
};

const formatClubArticle = (item: DataItem, detail: ClubThreadMainDetail) => {
    const pubDate = parseChinaDate(detail.addtime);
    const image = detail.images?.pics?.[0];
    return {
        ...item,
        title: detail.title || item.title,
        description: normalizeContent(detail.raw_content || detail.content || ''),
        ...(detail.nickname && { author: detail.nickname }),
        ...(image && { image: resolveUrl(image) }),
        ...(pubDate && { pubDate }),
    } satisfies DataItem;
};

const isAli213NewsUrl = (value: string) => value.startsWith('https://3g.ali213.net/news/html/') || value.startsWith('http://3g.ali213.net/news/html/');

const isAli213ClubUrl = (value: string) => {
    try {
        const url = new URL(value);
        return url.hostname === 'club.ali213.net' && url.pathname.startsWith('/application/thread/');
    } catch {
        return false;
    }
};

const getClubId = (value: string) => {
    if (!isAli213ClubUrl(value)) {
        return;
    }

    return new URL(value).searchParams.get('id') || undefined;
};

const getExternalArticle = async (item: DataItem) => {
    if (!item.link) {
        return item;
    }

    const sourceResponse = await ofetch(item.link);
    const $ = load(sourceResponse);
    const redirectUrl = $('#redirectTips').attr('data-link');
    const articleUrl = redirectUrl ? resolveUrl(redirectUrl, item.link) : item.link;
    const articleResponse = redirectUrl ? await ofetch(articleUrl) : sourceResponse;
    const $$ = load(articleResponse);
    const content = $$('.qzcmt-content-txt').first();

    if (!content.length) {
        return item;
    }

    const date = parseChinaDate($$('.qzcmt-user .time').first().text().trim());
    const image = $$('.qzcmt-img img').first().attr('src');
    const author = $$('.qzcmt-user .uname').first().text().trim();
    return {
        ...item,
        title: $$('.qzcmt-tit h3').first().text().trim() || item.title,
        link: articleUrl,
        description: normalizeContent(content.html() ?? ''),
        ...(date && { pubDate: date }),
        ...(author && { author }),
        ...(image && { image: resolveUrl(image, articleUrl) }),
    } satisfies DataItem;
};

const getClubArticle = async (item: DataItem) => {
    if (!item.id) {
        return item;
    }

    const clubResponse = await ofetch<ClubResponse>(`https://club.ali213.net/application/thread/threadmaindetail?id=${item.id}&step=1&token=`);
    const detail = clubResponse?.data?.threadMainDetail;
    return detail ? formatClubArticle(item, detail) : item;
};

const getNewsArticle = async (item: DataItem) => {
    if (!item.id) {
        return item;
    }

    const newsResponse = await ofetch<NewsDetail>(`https://3g.ali213.net/app/news/newsdetailN?v=1&id=${item.id}&yb=1`, { parseResponse: JSON.parse });
    return newsResponse?.Content ? formatNewsArticle(item, newsResponse) : item;
};

export const getArticle = (item: DataItem) => {
    if (!item.link) {
        return Promise.resolve(item);
    }

    const clubId = getClubId(item.link);
    const article = clubId && !item.id ? { ...item, id: clubId } : item;
    const getContent = () => {
        if (isAli213NewsUrl(article.link!)) {
            return getNewsArticle(article);
        }
        if (isAli213ClubUrl(article.link!)) {
            return getClubArticle(article);
        }
        return getExternalArticle(article);
    };
    return cache.tryGet(item.link, getContent) as Promise<DataItem>;
};

export const mdTableBuilder = (data: IdNameMap[]) => {
    const table = '|' + data.map((item) => `${item.type}|`).join('') + '\n|' + Array.from({ length: data.length }, () => '---|').join('') + '\n|' + data.map((item) => `${item.name}|`).join('') + '\n';
    return table;
};
