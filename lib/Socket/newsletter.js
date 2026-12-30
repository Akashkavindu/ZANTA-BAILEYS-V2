
import { Boom } from '@hapi/boom';
import { QueryIds, XWAPaths } from '../Types/index.js';
import { generateMessageIDV2 } from '../Utils/generics.js';
import { generateProfilePicture } from '../Utils/messages-media.js';
import { getBinaryNodeChild } from '../WABinary/index.js';
import { makeGroupsSocket } from './groups.js';
import { executeWMexQuery as genericExecuteWMexQuery } from './mex.js';

const parseNewsletterCreateResponse = (response) => {
    if (!response?.id) {
        throw new Boom('Failed to create newsletter, the response has no id', {
            statusCode: 400,
            data: response
        });
    }

    const {
        id,
        thread_metadata: thread,
        viewer_metadata: viewer
    } = response;

    return {
        id,
        owner: undefined,
        name: thread?.name?.text ?? '',
        creation_time: thread?.creation_time
            ? parseInt(thread.creation_time, 10)
            : undefined,
        description: thread?.description?.text,
        invite: thread?.invite,
        subscribers: thread?.subscribers_count
            ? parseInt(thread.subscribers_count, 10)
            : undefined,
        verification: thread?.verification,
        picture: thread?.picture
            ? {
                id: thread.picture.id,
                directPath: thread.picture.direct_path
            }
            : undefined,
        mute_state: viewer?.mute
    };
};

const parseNewsletterMetadata = (result) => {
    if (typeof result !== 'object' || result === null) {
        return null;
    }

    if ('id' in result && typeof result.id === 'string') {
        return result;
    }

    if (
        'result' in result &&
        typeof result.result === 'object' &&
        result.result !== null &&
        'id' in result.result
    ) {
        return result.result;
    }

    return null;
};

export const makeNewsletterSocket = (config) => {
    const sock = makeGroupsSocket(config);
    const { query, generateMessageTag } = sock;

    const executeWMexQuery = (variables, queryId, dataPath) => {
        return genericExecuteWMexQuery(
            variables,
            queryId,
            dataPath,
            query,
            generateMessageTag
        );
    };

    // Send newsletter message node
    const _sendNewsletterNode = async (
        jid,
        encodedBytes,
        msgId,
        extraAttrs = {}
    ) => {
        const stanza = {
            tag: 'message',
            attrs: {
                to: jid,
                id: msgId,
                type: 'text',
                ...extraAttrs
            },
            content: [
                {
                    tag: 'plaintext',
                    attrs: {},
                    content: encodedBytes
                }
            ]
        };

        await query(stanza);
    };

    const newsletterUpdate = async (jid, updates) => {
        const variables = {
            newsletter_id: jid,
            updates: {
                ...updates,
                settings: null
            }
        };

        return executeWMexQuery(
            variables,
            QueryIds.UPDATE_METADATA,
            'xwa2_newsletter_update'
        );
    };

    return {
        ...sock,

        newsletterCreate: async (name, description) => {
            const variables = {
                input: {
                    name,
                    description: description ?? null
                }
            };

            const rawResponse = await executeWMexQuery(
                variables,
                QueryIds.CREATE,
                XWAPaths.xwa2_newsletter_create
            );

            return parseNewsletterCreateResponse(rawResponse);
        },

        newsletterUpdate,

        newsletterSubscribers: async (jid) => {
            return executeWMexQuery(
                { newsletter_id: jid },
                QueryIds.SUBSCRIBERS,
                XWAPaths.xwa2_newsletter_subscribers
            );
        },

        newsletterMetadata: async (type, key) => {
            const variables = {
                fetch_creation_time: true,
                fetch_full_image: true,
                fetch_viewer_metadata: true,
                input: {
                    key,
                    type: type.toUpperCase()
                }
            };

            const result = await executeWMexQuery(
                variables,
                QueryIds.METADATA,
                XWAPaths.xwa2_newsletter_metadata
            );

            return parseNewsletterMetadata(result);
        },

        newsletterFollow: (jid) => {
            return executeWMexQuery(
                { newsletter_id: jid },
                QueryIds.FOLLOW,
                XWAPaths.xwa2_newsletter_join_v2
            );
        },

        newsletterUnfollow: (jid) => {
            return executeWMexQuery(
                { newsletter_id: jid },
                QueryIds.UNFOLLOW,
                XWAPaths.xwa2_newsletter_leave_v2
            );
        },

        newsletterMute: (jid) => {
            return executeWMexQuery(
                { newsletter_id: jid },
                QueryIds.MUTE,
                XWAPaths.xwa2_newsletter_mute_v2
            );
        },

        newsletterUnmute: (jid) => {
            return executeWMexQuery(
                { newsletter_id: jid },
                QueryIds.UNMUTE,
                XWAPaths.xwa2_newsletter_unmute_v2
            );
        },

        newsletterUpdateName: async (jid, name) => {
            return newsletterUpdate(jid, { name });
        },

        newsletterUpdateDescription: async (jid, description) => {
            return newsletterUpdate(jid, { description });
        },

        newsletterUpdatePicture: async (jid, content) => {
            const { img } = await generateProfilePicture(content);

            return newsletterUpdate(jid, {
                picture: img.toString('base64')
            });
        },

        newsletterRemovePicture: async (jid) => {
            return newsletterUpdate(jid, {
                picture: ''
            });
        },

        // Send newsletter media
        newsletterSendMedia: async (
            jid,
            content,
            waUploadToServer,
            options = {}
        ) => {
            const {
                encodeNewsletterMessage,
                prepareWAMessageMedia
            } = await import('../Utils/index.js');

            const msgId =
                options.messageId ||
                generateMessageIDV2(sock.user?.id);

            const mediaMsg = await prepareWAMessageMedia(content, {
                upload: waUploadToServer,
                logger: config.logger,
                mediaCache: config.mediaCache,
                options: config.options,
                jid
            });

            const encoded = encodeNewsletterMessage(mediaMsg);

            await _sendNewsletterNode(
                jid,
                encoded,
                msgId,
                options.additionalAttributes || {}
            );

            return {
                key: {
                    remoteJid: jid,
                    fromMe: true,
                    id: msgId
                },
                message: mediaMsg
            };
        },

        // Send newsletter text and other messages
        newsletterSend: async (
            jid,
            content,
            waUploadToServer,
            options = {}
        ) => {
            const {
                encodeNewsletterMessage,
                prepareWAMessageMedia
            } = await import('../Utils/index.js');

            const msgId =
                options.messageId ||
                generateMessageIDV2(sock.user?.id);

            let encoded;
            let resultMessage;

            // Simple text message
            if (typeof content === 'string') {
                const message = {
                    conversation: content
                };

                encoded = encodeNewsletterMessage(message);
                resultMessage = message;

            // Text message with options
            } else if (content?.text) {
                const message = {
                    conversation: content.text
                };

                encoded = encodeNewsletterMessage(message);
                resultMessage = message;

            // Media message
            } else if (
                content?.image ||
                content?.video ||
                content?.audio ||
                content?.document ||
                content?.sticker
            ) {
                const mediaMsg = await prepareWAMessageMedia(content, {
                    upload: waUploadToServer,
                    logger: config.logger,
                    mediaCache: config.mediaCache,
                    options: config.options,
                    jid
                });

                encoded = encodeNewsletterMessage(mediaMsg);
                resultMessage = mediaMsg;

            // Interactive message
            } else if (
                content?.buttons ||
                content?.interactiveMessage
            ) {
                const { proto } = await import('../../WAProto/index.js');

                const interactiveMessage =
                    proto.Message.InteractiveMessage.create({
                        body: proto.Message.InteractiveMessage.Body.create({
                            text: content.text || content.body || ''
                        }),

                        footer: content.footer
                            ? proto.Message.InteractiveMessage.Footer.create({
                                text: content.footer
                            })
                            : undefined,

                        nativeFlowMessage:
                            proto.Message.InteractiveMessage.NativeFlowMessage.create({
                                buttons: (content.buttons || []).map((button) =>
                                    proto.Message.InteractiveMessage
                                        .NativeFlowMessage
                                        .NativeFlowButton.create(button)
                                )
                            })
                    });

                const message = proto.Message.create({
                    interactiveMessage
                });

                encoded = encodeNewsletterMessage(message);
                resultMessage = message;

            // Other message types
            } else {
                encoded = encodeNewsletterMessage(content);
                resultMessage = content;
            }

            await _sendNewsletterNode(
                jid,
                encoded,
                msgId,
                options.additionalAttributes || {}
            );

            return {
                key: {
                    remoteJid: jid,
                    fromMe: true,
                    id: msgId
                },
                message: resultMessage
            };
        },

        // Send encoded newsletter message directly
        newsletterSendDirect: async (
            jid,
            message,
            options = {}
        ) => {
            const {
                encodeNewsletterMessage
            } = await import('../Utils/index.js');

            const msgId =
                options.messageId || generateMessageTag();

            const encoded = encodeNewsletterMessage(message);

            await _sendNewsletterNode(
                jid,
                encoded,
                msgId,
                options.additionalAttributes || {}
            );

            return true;
        },

        newsletterReactMessage: async (jid, serverId, reaction) => {
            const result = await query({
                tag: 'message',
                attrs: {
                    to: jid,
                    ...(reaction ? {} : { edit: '7' }),
                    type: 'reaction',
                    server_id: serverId,
                    id: generateMessageIDV2(
                        sock.authState?.creds?.me?.id
                    )
                },
                content: [
                    {
                        tag: 'reaction',
                        attrs: reaction
                            ? { code: reaction }
                            : {}
                    }
                ]
            });

            if (result?.attrs?.error) {
                throw new Boom(
                    'Server rejected the newsletter reaction',
                    {
                        statusCode: Number(result.attrs.error) || 502,
                        data: result
                    }
                );
            }
        },

        newsletterFetchMessages: async (
            jid,
            count,
            since,
            after
        ) => {
            const messageUpdateAttrs = {
                count: count.toString()
            };

            if (typeof since === 'number') {
                messageUpdateAttrs.since = since.toString();
            }

            if (after) {
                messageUpdateAttrs.after = after.toString();
            }

            const result = await query({
                tag: 'iq',
                attrs: {
                    id: generateMessageTag(),
                    type: 'get',
                    xmlns: 'newsletter',
                    to: jid
                },
                content: [
                    {
                        tag: 'message_updates',
                        attrs: messageUpdateAttrs
                    }
                ]
            });

            return result;
        },

        subscribeNewsletterUpdates: async (jid) => {
            const result = await query({
                tag: 'iq',
                attrs: {
                    id: generateMessageTag(),
                    type: 'set',
                    xmlns: 'newsletter',
                    to: jid
                },
                content: [
                    {
                        tag: 'live_updates',
                        attrs: {},
                        content: []
                    }
                ]
            });

            const liveUpdatesNode = getBinaryNodeChild(
                result,
                'live_updates'
            );

            const duration = liveUpdatesNode?.attrs?.duration;

            return duration
                ? { duration }
                : null;
        },

        newsletterAdminCount: async (jid) => {
            const response = await executeWMexQuery(
                { newsletter_id: jid },
                QueryIds.ADMIN_COUNT,
                XWAPaths.xwa2_newsletter_admin_count
            );

            return response.admin_count;
        },

        newsletterChangeOwner: async (jid, newOwnerJid) => {
            await executeWMexQuery(
                {
                    newsletter_id: jid,
                    user_id: newOwnerJid
                },
                QueryIds.CHANGE_OWNER,
                XWAPaths.xwa2_newsletter_change_owner
            );
        },

        newsletterDemote: async (jid, userJid) => {
            await executeWMexQuery(
                {
                    newsletter_id: jid,
                    user_id: userJid
                },
                QueryIds.DEMOTE,
                XWAPaths.xwa2_newsletter_demote
            );
        },

        newsletterDelete: async (jid) => {
            await executeWMexQuery(
                { newsletter_id: jid },
                QueryIds.DELETE,
                XWAPaths.xwa2_newsletter_delete_v2
            );
        }
    };
};
