import { load } from 'cheerio';

import { config } from '@/config';
import type { DataItem, Route } from '@/types';
import { ViewType } from '@/types';
import cache from '@/utils/cache';
import { manager } from '@/utils/cookie-cloud';
import logger from '@/utils/logger';
import ofetch from '@/utils/ofetch';
import { parseDate } from '@/utils/parse-date';

export const route: Route = {
    path: '/podcast/:id',
    categories: ['multimedia'],
    view: ViewType.Audios,
    example: '/xiaoyuzhou/podcast/6021f949a789fca4eff4492c',
    parameters: { id: '播客 id 或单集 id，可以在小宇宙播客的 URL 中找到' },
    features: {
        requireConfig: [
            {
                name: 'COOKIE_CLOUD_HOST',
                optional: true,
                description: 'CookieCloud 服务地址，用于同步小宇宙登录 cookie',
            },
            {
                name: 'COOKIE_CLOUD_UUID',
                optional: true,
                description: 'CookieCloud UUID',
            },
            {
                name: 'COOKIE_CLOUD_PASSWORD',
                optional: true,
                description: 'CookieCloud password',
            },
        ],
        requirePuppeteer: false,
        antiCrawler: false,
        supportBT: false,
        supportPodcast: false,
        supportScihub: false,
    },
    radar: [
        {
            source: ['xiaoyuzhoufm.com/podcast/:id', 'xiaoyuzhoufm.com/episode/:id'],
        },
    ],
    name: '播客',
    maintainers: ['hondajojo', 'jtsang4', 'pseudoyu', 'cscnk52'],
    handler,
    url: 'xiaoyuzhoufm.com/',
};

const baseUrl = 'https://www.xiaoyuzhoufm.com';
const apiBaseUrl = 'https://api.xiaoyuzhoufm.com';

const isPaidEpisode = (episode) => episode.payType === 'PAY_EPISODE' || episode.isPrivateMedia || Boolean(episode.product);

const isEpisodeOwned = (episode) => !isPaidEpisode(episode) || Boolean(episode.isOwned);

const decorateTitle = (episode) => {
    if (!isPaidEpisode(episode)) {
        return episode.title;
    }
    return `${episode.title}${isEpisodeOwned(episode) ? '[已付]' : '[付费]'}`;
};

const getEnclosureUrl = (episode) => {
    if (isPaidEpisode(episode) && !isEpisodeOwned(episode)) {
        return episode.trial?.segment || episode.enclosure?.url;
    }
    return episode.media?.source?.url || episode.enclosure?.url;
};

async function getAuthenticatedEpisode(eid: string, accessToken?: string) {
    if (!accessToken) {
        return;
    }

    try {
        const response: any = await ofetch(`${apiBaseUrl}/v1/episode/get?eid=${eid}`, {
            headers: {
                'x-jike-access-token': accessToken,
            },
        });
        return response.data;
    } catch {
        return;
    }
}

async function getPublicEpisode(eid: string, buildId: string) {
    const response: any = await ofetch(`${baseUrl}/_next/data/${buildId}/episode/${eid}.json`);
    return response.pageProps.episode;
}

async function handler(ctx) {
    await manager.initial(config.cookieCloud);
    const cookies = await manager.cookieJar.getCookies(baseUrl);
    logger.info('cookie' + cookies);
    const accessToken = cookies.find((item) => item.key === 'x-jike-access-token')?.value;
    logger.info('accessToken: ' + accessToken);

    const id = ctx.req.param('id');
    let link;
    let response;
    let $;
    let pageData;

    // First try podcast URL, if that fails try episode URL
    try {
        link = `${baseUrl}/podcast/${id}`;
        response = await ofetch(link);

        $ = load(response);
        const nextDataElement = $('#__NEXT_DATA__').get(0);
        pageData = JSON.parse(nextDataElement.children[0].data);

        // If no episodes found, we should try episode URL
        if (!pageData.props.pageProps.podcast?.episodes) {
            throw new Error('No episodes found in podcast data');
        }
    } catch {
        // Try as episode instead
        link = `${baseUrl}/episode/${id}`;
        response = await ofetch(link);

        $ = load(response);
        const podcastLink = $('a[href^="/podcast/"].name').attr('href');

        if (podcastLink) {
            const podcastId = podcastLink.split('/').pop();
            link = `${baseUrl}/podcast/${podcastId}`;
            response = await ofetch(link);

            $ = load(response);
            const nextDataElement = $('#__NEXT_DATA__').get(0);
            pageData = JSON.parse(nextDataElement.children[0].data);
        }
    }

    let episodes = pageData.props.pageProps.podcast.episodes.map((item) => ({
        title: decorateTitle(item),
        enclosure_url: getEnclosureUrl(item),
        itunes_duration: item.duration,
        enclosure_type: item.media?.mimeType || 'audio/mpeg',
        link: `${baseUrl}/episode/${item.eid}`,
        eid: item.eid,
        pubDate: parseDate(item.pubDate),
        itunes_item_image: (item.image || item.podcast?.image)?.smallPicUrl,
    }));

    episodes = await Promise.all(
        episodes.map((item) =>
            cache.tryGet(`${item.link}:${accessToken ? 'authenticated' : 'public'}`, async () => {
                const episodeItem = (await getAuthenticatedEpisode(item.eid, accessToken)) || (await getPublicEpisode(item.eid, pageData.buildId));
                item.title = decorateTitle(episodeItem);
                item.enclosure_url = getEnclosureUrl(episodeItem);
                item.enclosure_type = episodeItem.media?.mimeType || item.enclosure_type;
                item.description = episodeItem.shownotes || episodeItem.description || episodeItem.title || '';
                return item as DataItem;
            })
        )
    );

    return {
        title: pageData.props.pageProps.podcast.title,
        link: `${baseUrl}/podcast/${pageData.props.pageProps.podcast.pid}`,
        itunes_author: pageData.props.pageProps.podcast.author,
        itunes_category: '',
        image: pageData.props.pageProps.podcast.image.smallPicUrl,
        item: episodes,
        description: pageData.props.pageProps.podcast.description,
    };
}
