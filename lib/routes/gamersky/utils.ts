import { load } from 'cheerio';

import type { DataItem } from '@/types';
import cache from '@/utils/cache';
import ofetch from '@/utils/ofetch';
import { parseDate } from '@/utils/parse-date';
import timezone from '@/utils/timezone';

interface idNameMap {
    type: string;
    name: string;
    nodeId: string;
    suffix?: string;
}

interface ArticleList {
    status: string;
    totalPages: number;
    body: string;
}

interface UserArticleList {
    status: string;
    body: string;
    total: number;
}

interface PostAuthor {
    name?: string;
}

interface Post {
    id?: number | string;
    author?: PostAuthor;
    contentInHtml?: string;
    publishTime?: string;
    thumbnailUrl?: string;
    title?: string;
}

interface PostPageResponse {
    post?: Post;
}

// gamersky resets the connection when Referer points to its own domains, which RSSHub sets by default
const headers = { Referer: 'https://www.google.com/' };

const postPageUrl = 'https://router11.gamersky.com/@/postPage/index/6.33.60/0/App_Android';

const resolveUrl = (url: string) => (url.startsWith('//') ? `https:${url}` : url);

const getPostPage = async (postUrl: string) => {
    const response = await ofetch<PostPageResponse>(postPageUrl, {
        method: 'POST',
        headers: {
            ...headers,
            'Content-Type': 'application/json; charset=utf-8',
            'User-Agent': 'GSApp/6.33.60 (Android) Android/16 wap_dingBuDaoHang/CPH2747',
        },
        body: JSON.stringify({ postUrl }),
    });
    return response.post;
};

const getRedirectUrl = (content?: string) => content?.match(/_gsObjectPageURL\s*=\s*["']([^"']+)["']/)?.[1];

const getSourceId = (url: string) => {
    try {
        const parsedUrl = new URL(url);
        return parsedUrl.searchParams.get('contentId') || parsedUrl.pathname.match(/\/(\d+)\.shtml$/)?.[1];
    } catch {
        return;
    }
};

const appendSourceId = (url: string, sourceId?: string) => {
    if (!sourceId) {
        return url;
    }

    const resolvedUrl = new URL(url);
    resolvedUrl.searchParams.set('sourceId', sourceId);
    return resolvedUrl.href;
};

const normalizeContent = (html: string) => {
    const $ = load(html);
    const content = $.root();
    content.find('.appGameBuyCardIframe, .GSAppButton, .Mid2L_down').remove();
    content.find('a').each((_, element) => {
        if (element.attribs.href === 'javascript:void(0);') {
            element.attribs.href = '';
        }
    });
    content.find('img').each((_, element) => {
        const imageUrl = element.attribs.imageurl || element.attribs['data-origin'] || element.attribs.sourceimageurl || element.attribs.src;
        if (imageUrl) {
            element.attribs.src = resolveUrl(imageUrl);
        }
    });
    content.find('iframe').each((_, element) => {
        const iframeUrl = element.attribs.src === 'about:blank' ? element.attribs['data-pageurl'] || element.attribs['data-src'] || element.attribs.originalsrc : element.attribs.src;
        if (iframeUrl) {
            element.attribs.src = resolveUrl(iframeUrl);
        }
    });
    content.find('[style]').each((_, element) => {
        element.attribs.style = '';
    });
    return content.html() ?? '';
};

export const getArticleList = async (nodeId: string) => {
    const response = await ofetch<ArticleList>(
        `https://db2.gamersky.com/LabelJsonpAjax.aspx?${new URLSearchParams({
            jsondata: JSON.stringify({
                type: 'updatenodelabel',
                isCache: true,
                cacheTime: 60,
                nodeId,
                isNodeId: 'true',
                page: 1,
            }),
        })}`,
        {
            headers,
            parseResponse: (txt) => JSON.parse(txt.match(/\((.+)\);/)?.[1] ?? '{}'),
        }
    );
    return response.body;
};

export const parseArticleList = (response: string) => {
    const $ = load(response);
    return $('li')
        .toArray()
        .map((item) => {
            const ele = $(item);
            const a = ele.find('.tt').length ? ele.find('.tt') : ele.find('a');
            const title = a.text();
            const link = a.attr('href');
            const pubDate = timezone(parseDate(ele.find('.time').text()), 8);
            const description = ele.find('.txt').text();
            if (!link) {
                return;
            }
            return {
                title,
                link,
                pubDate,
                description,
            };
        })
        .filter((item) => item !== undefined) satisfies DataItem[];
};

export const getArticle = (item: DataItem) => {
    const link = item.link;
    if (!link) {
        return Promise.resolve(item);
    }

    return cache.tryGet(`gamersky:article:v2:${link}`, async () => {
        const sourcePost = await getPostPage(link);
        const redirectUrl = getRedirectUrl(sourcePost?.contentInHtml);
        const sourceId = getSourceId(link) || (sourcePost?.id ? String(sourcePost.id) : undefined);
        const post = redirectUrl ? await getPostPage(appendSourceId(redirectUrl, sourceId)) : sourcePost;

        if (!post?.contentInHtml) {
            return item;
        }

        const pubDate = post.publishTime ? parseDate(post.publishTime) : undefined;
        const author = post.author?.name;
        return {
            ...item,
            title: post.title || item.title,
            description: normalizeContent(post.contentInHtml),
            ...(post.thumbnailUrl && { image: resolveUrl(post.thumbnailUrl) }),
            ...(pubDate && { pubDate }),
            ...(author && { author }),
        } satisfies DataItem;
    }) as Promise<DataItem>;
};

export const getUserArticleList = async (userId: string) => {
    const response = await ofetch<UserArticleList>(
        `https://i.gamersky.com/u/api/v2/GetUserContent?${new URLSearchParams({
            jsondata: JSON.stringify({ pageIndex: 1, pageSize: 20, userId }),
        })}`,
        {
            headers,
            parseResponse: (txt) => JSON.parse(txt.slice(1, -2)),
        }
    );
    return response.body;
};

export const parseUserArticleList = (body: string) => {
    const $ = load(body);
    const list = $('.cmt-list');
    const info = list.find('.uname').first();
    return {
        uname: info.text(),
        link: info.attr('href'),
        list: list.toArray().map((item) => {
            const e = $(item);
            const title = e.find('.qzcmt-content-tit a');
            return {
                title: title.text(),
                link: title.attr('href'),
                pubDate: parseDate(e.attr('data-time')!),
                description: e.find('.qzcmt-content-txt span').text(),
            };
        }) as DataItem[],
    };
};

export const getUserArticle = (item: DataItem) =>
    cache.tryGet(item.link!, async () => {
        const response = await ofetch(item.link!, { headers });
        const $ = load(response);
        item.description = $('.qzcmt-content-txt').html() || item.description;
        return item;
    });

export function mdTableBuilder(data: idNameMap[]) {
    const table = '|' + data.map((item) => `${item.type}|`).join('') + '\n|' + Array.from({ length: data.length }, () => '---|').join('') + '\n|' + data.map((item) => `${item.name}|`).join('') + '\n';
    return table;
}
