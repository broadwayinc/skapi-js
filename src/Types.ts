import type SkapiError from './main/error';

export type Condition = 'gt' | 'gte' | 'lt' | 'lte' | 'eq' | '>' | '>=' | '<' | '<=' | '=';


/**
 * ICE servers for a WebRTC connection: one url (default "stun:stun.skapi.com:3468"), or a list of
 * { urls, username?, credential? }. A TURN relay, for users whose network blocks direct
 * connections, goes in the list with its login; keep a STUN entry beside it.
 */
export type RTCIceOption = string | Array<{ urls: string | string[]; username?: string; credential?: string; }>;

/**
 * What a local track is. The SDK names the tracks it captures itself ('camera', 'microphone',
 * 'screen'); a stream or track the app passes is 'custom' unless the app names it in share().
 * The other side reads the name on its 'track' event, as `source`.
 */
export type RTCMediaSource = 'camera' | 'microphone' | 'screen' | 'custom' | (string & {});

/** Screen capture: true, or the options of getDisplayMedia() plus a contentHint for the video track. */
export type RTCScreenOption = boolean | (DisplayMediaStreamOptions & { contentHint?: 'text' | 'detail' | 'motion'; });

/**
 * The media a side sends. A MediaStream is sent as it is. An object names what the SDK should
 * capture: `audio` and `video` are passed to getUserMedia() (a boolean or track constraints),
 * `screen` to getDisplayMedia(). Either may instead be a MediaStreamTrack the page already
 * holds, sent as the microphone or the camera without a new capture (so without a new permission
 * prompt); pass `track.clone()` to keep using the original after the call, since hanging up
 * stops every track on the call. Omitted, or everything false, sends no media.
 */
export type RTCMediaOption = MediaStream | {
    audio?: boolean | MediaTrackConstraints | MediaStreamTrack;
    video?: boolean | MediaTrackConstraints | MediaStreamTrack;
    screen?: RTCScreenOption;
};

/** Codec order, sender limits and priority, applied to every track of the kind, now and when one is added later. */
export type RTCEncodingOption = {
    video?: {
        codecs?: string[]; // preferred first, by name ('VP9', 'H264', 'AV1') or mime type ('video/VP9'); the rest keep their order after them
        maxBitrate?: number; // bits per second
        maxFramerate?: number;
        scaleResolutionDownBy?: number; // 2 sends half the width and height
        priority?: 'very-low' | 'low' | 'medium' | 'high'; // what this kind gets when the bandwidth is short: the browser trims the lower priority first
    };
    audio?: {
        codecs?: string[];
        maxBitrate?: number; // bits per second
        priority?: 'very-low' | 'low' | 'medium' | 'high'; // 'high' for the voice and 'low' for the video keeps the voice whole on a thin connection
    };
};

/**
 * What setEncoding() changes during a call: the limits of RTCEncodingOption without the codecs, which are
 * agreed when the call starts. A limit left out stays as it is, null takes it off. `active: false` stops
 * sending the tracks without taking them off the call; true goes on.
 */
export type RTCEncodingChange = {
    video?: {
        active?: boolean;
        maxBitrate?: number | null; // bits per second
        maxFramerate?: number | null;
        scaleResolutionDownBy?: number | null; // 2 sends half the width and height
        priority?: 'very-low' | 'low' | 'medium' | 'high' | null;
    };
    audio?: {
        active?: boolean;
        maxBitrate?: number | null; // bits per second
        priority?: 'very-low' | 'low' | 'medium' | 'high' | null;
    };
};

/** A data channel to open: a preset name, or RTCDataChannelInit with `protocol` as its label. */
export type RTCChannelOption = RTCDataChannelInit | 'default' | 'text-chat' | 'file-transfer' | 'video-chat' | 'voice-chat' | 'gaming';

export type RTCReceiverParams = {
    ice?: RTCIceOption;
    icePolicy?: 'all' | 'relay'; // 'relay' sends everything through the TURN relay, even where a direct path exists
    media?: RTCMediaOption;
    receive?: { audio?: boolean; video?: boolean; }; // ask for a kind you do not send yourself, so it arrives without a renegotiation
    encoding?: RTCEncodingOption;
    channels?: RTCChannelOption[]; // channels this side opens; the caller opens 'default' when omitted, the answering side none
}

export type RTCConnectorParams = RTCReceiverParams & {
    cid: string;
    meta?: Record<string, any>; // a small JSON object the other side reads on its 'rtc:incoming' message before it answers
    ringTimeout?: number; // milliseconds to wait for an answer; none by default
}

export type RTCConnector = {
    hangup: () => void;
    connection: Promise<RTCResolved>;
}

/** Options of share(): for 'screen' the getDisplayMedia() options plus contentHint, for 'camera' and 'microphone' the track constraints, for a stream or track of your own `source`, its name on the other side. */
export type RTCShareOptions = {
    [key: string]: any;
    contentHint?: 'text' | 'detail' | 'motion';
    source?: string;
};

/** A file sent or received over a call. `mime` is the file's type, or application/octet-stream when the sender's browser knew none. */
export type RTCFileInfo = {
    id: string;
    name: string;
    size: number;
    mime: string;
};

export type RTCSendFileOptions = {
    name?: string; // the name the other side gets; the file's own name by default
    onProgress?: (sent: number, total: number) => void; // bytes handed to the connection so far
};

export type RTCResolved = {
    cid: string;
    target: RTCPeerConnection;
    channels: {
        [protocol: string]: RTCDataChannel
    };
    hangup: () => void;
    media: MediaStream; // every local track on the call, camera, microphone, screen and what share() added
    meta: Record<string, any>; // what the caller passed as `meta`, on both sides
    /** Local tracks, all of them or those of one source. */
    tracks: (source?: RTCMediaSource) => MediaStreamTrack[];
    /** Adds the screen, the camera, the microphone, or a stream or track of your own to the call, and resolves with the tracks added. The other side gets them on its 'track' event. */
    share: (what: 'screen' | 'camera' | 'microphone' | MediaStream | MediaStreamTrack, options?: RTCShareOptions) => Promise<MediaStreamTrack[]>;
    /** Takes the tracks of a source, or one track, off the call and stops them. */
    unshare: (what: RTCMediaSource | MediaStreamTrack) => void;
    /** Swaps a track for another of the same kind without a new negotiation: a camera switch, a new microphone. The old track is stopped. */
    replace: (what: RTCMediaSource | MediaStreamTrack, track: MediaStreamTrack) => Promise<void>;
    /** Pauses or resumes what is sent: `audio` the microphone, `video` the camera and other video, `screen` the screen. true pauses, false resumes, omitted leaves it. */
    mute: (what: { audio?: boolean; video?: boolean; screen?: boolean; }) => void;
    /** Changes the quality of what is sent, during the call and without a new negotiation: of every track, or of one source or one track (`what`). What the call started with in `encoding` stays, under the change. */
    setEncoding: (encoding: RTCEncodingChange, what?: RTCMediaSource | MediaStreamTrack) => Promise<void>;
    /** Opens a data channel during the call. */
    addChannel: (protocol: string, init?: RTCDataChannelInit) => RTCDataChannel;
    /** Sends a file straight to the other side, in order, over a reliable data channel the SDK opens itself. Resolves once the other side has the whole file; it gets 'fileprogress' events and then a 'file' event holding the File. */
    sendFile: (file: Blob, options?: RTCSendFileOptions) => Promise<RTCFileInfo>;
}

export type RTCEvent = {
    type: 'track' | 'trackmute' | 'trackunmute' | 'trackended' | 'unshare' | 'connectionstatechange' | 'reconnecting' | 'reconnected' | 'lost' | 'cidchange' | 'close' | 'message' | 'open' | 'bufferedamountlow' | 'error' | 'file' | 'fileprogress' | 'icecandidate' | 'icecandidateend' | 'icecandidateerror' | 'iceconnectionstatechange' | 'icegatheringstatechange' | 'negotiationneeded' | 'signalingstatechange' | 'ringtimeout';
    [key: string]: any;
}

export type WebSocketMessage = {
    type: 'message' | 'error' | 'success' | 'close' | 'notice' | 'private' | 'reconnect' | 'rtc:incoming' | 'rtc:closed';
    message?: any;
    connectRTC?: (params: RTCReceiverParams, callback: (e: RTCEvent) => void) => Promise<RTCResolved>;
    hangup?: () => void; // Reject incoming RTC connection.
    meta?: Record<string, any>; // rtc:incoming: what the caller passed as `meta`
    sources?: string[]; // rtc:incoming: what the caller is sending, e.g. ['camera', 'microphone'] or ['screen']
    sender?: string; // user_id of the sender
    /**
     * Who sent it, set by the server from the sender's verified login, never by the sender:
     * 'owner' (the project owner), 'admin' (access group 90 ~ 99) or 'user'.
     * Set on 'message', 'private' and 'rtc:incoming'; null on notices and connection events.
     */
    sender_type?: 'owner' | 'admin' | 'user' | null;
    sender_cid?: string; // scid of the sender
    sender_rid?: string; // group of the sender
    code?: 'USER_LEFT' | 'USER_DISCONNECTED' | 'USER_JOINED' | null; // code for notice messeges
}

export type RealtimeCallback = (rt: WebSocketMessage) => void;

export type DelRecordQuery = Omit<GetRecordQuery, 'unique_id' | 'record_id'> & {
    unique_id?: string | string[]; // One unique ID, or up to 1000. Never empty ("" or []).
    record_id?: string | string[]; // One record ID, or up to 1000. Never empty ("" or []). Overrides unique_id.
};

export type GetRecordQuery = {
    unique_id?: string; // When unique_id is given, it will fetch the record with the given unique_id.
    record_id?: string; // When record_id is given, it will fetch the record with the given record_id. This overrides all other parameters.

    /**
     * One table in one access group: always a name AND an access group together.
     * Not needed with 'record_id', 'unique_id' or 'reference' (a record ID, a unique ID, or your own user ID);
     * needed for everything else, 'index' and 'tag' included.
     */
    table?: {
        /** Max 256 characters, where / ! * # % each count as 3. Blocks control chars and sentinel 􏿿. */
        name: string;
        /** Required. Number range: 0 ~ 99. 'public' = 0, 'authorized' = 1, 'admin' = 99. '*' is shorthand for 'private'. */
        access_group: number | 'private' | '*' | 'public' | 'authorized' | 'admin';
        /** User ID of subscription */
        subscription?: string;
    };

    /**
     * Referenced record ID or unique ID (string), or the object form: the records that reference it.
     * If user ID is given, it will fetch records that are uploaded by the user.
     * Without 'table' (signed-in users): every table. The user who uploaded the referenced record, and the users it
     * was shared with (grantPrivateRecordAccess), read EVERY record that references it: every access group, private
     * and subscription records. Anyone else: access groups 0 up to their own, no private records, and only the
     * subscription records they uploaded.
     */
    reference?: string | { record_id?: string; unique_id?: string; user_id?: string }

    /** Index condition and range cannot be used simultaneously.*/
    index?: {
        /** Custom names: max 256 characters, where / ! * # % each count as 3. Cannot start with "$". Blocks control chars and sentinel 􏿿. Reserved names: $uploaded, $updated, $referenced_count, $user_id. */
        name: string | '$updated' | '$uploaded' | '$referenced_count' | '$user_id';
        /** String value max 256 characters. Any punctuation is allowed and counts as one character, and values compare exactly as written. Blocks control chars and sentinel 􏿿. */
        value: string | number | boolean;
        /** For a string value: '>=' = 'starts with', '<=' = 'ends with'. When the name is a compound name ending in '.', '>=' / '<=' match the child name segment (starts / ends with). '>' / '<' are lexicographic; numbers/booleans compare normally. */
        condition?: Condition;
        range?: string | number | boolean;
    };
    tag?: string;
}

export type PostRecordConfig = {
    record_id?: string; // when record_id is given, it will update the record with the given record_id. If record_id is not given, it will create a new record. If unique ID is given as a record ID, it will update the record with the given unique ID. 
    unique_id?: string | null; // You can set unique_id to the record with the given unique_id. Null will remove unique_id from the record.
    readonly?: boolean; // When true, record cannot be updated or deleted.

    /** Table name not required when "record_id" is given.*/
    table?: {
        /** Max 256 characters, where / ! * # % each count as 3. Blocks control chars and sentinel 􏿿. */
        name?: string;
        /** Number range: 0 ~ 99. 'public' = 0, 'authorized' = 1, 'admin' = 99. '*' is shorthand for 'private'. Default: 'public' */
        access_group?: number | 'private' | '*' | 'public' | 'authorized' | 'admin';

        /** How the record reaches the uploader's subscribers. Signed-in users only. */
        subscription?: {
            is_subscription_record?: boolean; // When true, this record is a subscription record: the uploader's subscribers read it with getRecords() through table.subscription.
            upload_to_feed?: boolean; // When true, the record is added to the getFeed() of the uploader's subscribers who subscribed with get_feed.
            notify_subscribers?: boolean; // When true, creating the record sends a push notification to the uploader's subscribers who subscribed with get_notified. See "notification".
            feed_referencing_records?: boolean; // When true, records referencing this record are added to the getFeed() of this record's uploader.
            notify_referencing_records?: boolean; // When true, every new record referencing this one sends a push notification to this record's uploader's subscribers who subscribed with get_notified.
        } | null; // When null, it will remove all subscription settings from the record.
    };

    /**
     * Title and body of the push notification the record's creation sends to the uploader's
     * subscribers with table.subscription.notify_subscribers. Both are required, and together
     * they must fit 3072 bytes. Without it, subscribers get a default text. Ignored on updates
     * and without notify_subscribers.
     */
    notification?: {
        title: string;
        body: string;
    } | null;

    source?: {
        referencing_limit?: number; // Default: null (Infinite)
        prevent_multiple_referencing?: boolean; // If true, a single user can reference this record only once.
        can_remove_referencing_records?: boolean; // When true, owner of the record can remove any record that are referencing this record. Also when this record is deleted, all the record referencing this record will be deleted.
        /**
         * When true, the owner of this record can update the "data", "tags" and "index" of any record that references it,
         * or unlink it with reference: null. Nothing else of the referencing record can be changed this way.
         * Can be turned on only when the record is created (or later by the project owner / access group 99), and turned off at any time.
         */
        can_modify_referencing_records?: boolean;
        only_granted_can_reference?: boolean; // When true, only the user who has granted private access to the record can reference this record.
        /** Index restrictions for referencing records. null removes all restrictions. */
        referencing_index_restrictions?: {
            /** Not allowed: White space, special characters. Allowed: Alphanumeric, Periods. */
            name: string; // Allowed index name
            /** Not allowed: Periods, special characters. Allowed: Alphanumeric, White space. */
            value?: string | number | boolean; // Allowed index value
            range?: string | number | boolean; // Allowed index range
            condition?: 'gt' | 'gte' | 'lt' | 'lte' | 'eq' | 'ne' | '>' | '>=' | '<' | '<=' | '=' | '!='; // Allowed index value condition
        }[] | null;
        allow_granted_to_grant_others?: boolean; // When true, the user who has granted private access to the record can grant access to other users.
    };

    /** Can be record ID or unique ID */
    reference?: string | null; // When null, it will remove reference from the record.

    /** null removes index */
    index?: {
        /** Max 256 characters, where / ! * # % each count as 3. Cannot start with "$". Blocks control chars and sentinel 􏿿. */
        name: string;
        /** String value max 256 characters. Any punctuation is allowed and counts as one character, and values compare exactly as written. Blocks control chars and sentinel 􏿿. */
        value: string | number | boolean;
    } | null;

    tags?: string[] | null; // null removes all tags. each tag 1..256 characters, where / ! * # % each count as 3. Blocks control chars and sentinel 􏿿.
    remove_bin?: BinaryFile[] | string[] | null; // Removes bin data from the record. When null, it will remove all bin data.
    progress?: ProgressCallback; // Callback for database request progress. Useful when building progress bar.
}

export type BinaryFile = {
    access_group: number | 'private' | 'public' | 'authorized' | 'admin';
    filename: string;
    url: string;
    path: string;
    size: number;
    uploaded: number;
    getFile: (dataType?: 'base64' | 'download' | 'endpoint' | 'blob' | 'text' | 'info', progress?: ProgressCallback) => Promise<Blob | string | void | FileInfo>;
}

/**
 * Per-record encryption outcome. Present ONLY when the record's data went
 * through the client-side encryption layer, so its absence means the record was
 * stored in the clear.
 *
 * status 'encrypted' means the data in this object was decrypted successfully.
 * status 'failed' means `data` is null and `reason` says why:
 *   NO_SESSION_KEY      encryption is locked; call unlockEncryption()
 *   NOT_A_RECIPIENT     this user has no key wrap on the record
 *   BAD_KEY             the wrap did not open (wrong or rotated key)
 *   BINDING_MISMATCH    the envelope does not belong to this record
 *   CORRUPT             the payload failed its authentication tag
 *   UNSUPPORTED_VERSION written by a newer SDK
 *   ENCRYPTION_DISABLED the record is encrypted but this instance is not
 */
export type RecordEncryptionInfo = {
    status: 'encrypted' | 'failed';
    reason?: string;
    /** user_ids that hold a key wrap on this record. */
    recipients?: string[];
};

/** Options for `new Skapi(..., { encryption })`. */
export type EncryptionOptions = boolean | {
    /** PBKDF2 iteration count. Default 600000. Minimum 100000. */
    iterations?: number;
    /** 'tofu' pins a peer's key on first sight (default). 'strict' requires a prior pin. */
    trustPolicy?: 'tofu' | 'strict';
    /** Keep the master key in IndexedDB so a page reload stays unlocked. Default true. */
    persistDevice?: boolean;
    /**
     * Issue an encryption recovery code when encryption is first set up for a
     * user (shown once, in getConnectionInfo().encryption_recovery). Default 'code'.
     * 'none' opts out and accepts that a forgotten password means the user's
     * encrypted records are permanently unreadable.
     */
    recovery?: 'code' | 'none';
    /** Reserved keyring table name. Default '__skapi__keyring'. */
    table?: string;
};

export type RecordData = {
    record_id: string;
    unique_id?: string;
    user_id: string;
    updated: number;
    uploaded: number;
    referenced_count: number;
    /** Set only when the record's data passed through the encryption layer. */
    encrypted?: RecordEncryptionInfo;

    table: {
        name: string;
        /** Number range: 0 ~ 99 */
        access_group: number | 'private' | 'public' | 'authorized' | 'admin';
        /** Subscription settings of the record. See PostRecordConfig.table.subscription. */
        subscription?: {
            is_subscription_record: boolean; // When true, this record is a subscription record.
            upload_to_feed: boolean; // When true, the record is in the getFeed() of the uploader's subscribers who subscribed with get_feed.
            notify_subscribers: boolean; // When true, creating the record sent a push notification to the uploader's subscribers who subscribed with get_notified.
            feed_referencing_records: boolean; // When true, records referencing this record are added to the getFeed() of this record's uploader.
            notify_referencing_records: boolean; // When true, every new record referencing this one sends a push notification to the uploader's subscribers who subscribed with get_notified.
        };
    };
    source: {
        referencing_limit: number; // Default: null (Infinite)
        prevent_multiple_referencing: boolean; // If true, a single user can reference this record only once.
        can_remove_referencing_records: boolean; // When true, owner of the record can remove any record that are referencing this record. Also when this record is deleted, all the record referencing this record will be deleted.
        can_modify_referencing_records: boolean; // When true, owner of the record can update the data, tags and index of any record that references it, or unlink it with reference: null.
        only_granted_can_reference: boolean; // When true, only the user who has granted private access to the record can reference this record.
        referencing_index_restrictions?: {
            name: string; // Allowed index name
            value?: string | number | boolean; // Allowed index value
            range?: string | number | boolean; // Allowed index range
            condition?: 'gt' | 'gte' | 'lt' | 'lte' | 'eq' | 'ne' | '>' | '>=' | '<' | '<=' | '=' | '!='; // Allowed index value condition
        }[];
    };
    reference?: string; // record id of the referenced record.
    index?: {
        name: string;
        value: string | number | boolean;
    };
    data?: Record<string, any>;
    tags?: string[];
    bin: { [key: string]: BinaryFile[] };
    /** Uploader's IP address. Returned only to the uploader, the project owner and admins in access group 99; for anyone else it is '' ('0.0.0.0' for a record posted by a signed-out user). */
    ip: string;
    readonly: boolean;
    /**
     * user_id of the user who last updated this record when that was not its uploader
     * (the owner of the referenced record through source.can_modify_referencing_records, the project owner or an admin).
     * Absent when the uploader made the last update.
     */
    updated_by?: string;
    /**
     * Present ONLY on an element of a postRecords() result that the backend refused.
     * Such an element is an empty record (record_id is ""), and this carries the reason
     * the backend gave, e.g. { code: 'NOT_EXISTS', message: 'Reference "..." does not exists.' }.
     * A saved record never has it, so `record_id` stays the test for "did this save".
     */
    error?: { code?: string; message?: string;[key: string]: any };
}

export type Connection = {
    /** User's locale */
    locale: string;
    user_agent: string;
    /** Connected user's IP address */
    ip: string;
    /** Service group */
    group: number;
    /** Service name */
    service_name: string;
    /** Service description */
    service_description: string;
    /** Service options */
    opt: {
        freeze_database: boolean;
        prevent_inquiry: boolean;
        prevent_signup: boolean;
        prevent_anonymous: boolean;
        /**
         * BunnyQuery: whether the embeddable chat requires an account before a
         * visitor can use it. Unrelated to `prevent_anonymous`, which governs
         * anonymous record WRITES. Defaults to true.
         */
        require_login?: boolean;
        /**
         * Whether visitors may sign in with a temporary account (anonymousLogin()).
         * Off until the project owner turns it on. Unrelated to `prevent_anonymous`.
         */
        anonymous_login?: boolean;
    },
    ai_agent?: string; // AI agent info.
}

export type Form<T> = HTMLFormElement | FormData | SubmitEvent | T;

export type Newsletter = {
    /** Newsletter id */
    message_id: string;
    /** Time sent out */
    timestamp: number;
    /** Number of complaints */
    complaint: number;
    /** Number of read */
    read: number;
    /** Subject */
    subject: string;
    /**
     * Number of bounced.<br>
     * When e-mail address is bounced, skapi no longer sends e-mail to the bounced address.
     */
    bounced: string;
    /**
     * Url of the message html.
     */
    url: string;
    /** Number users delivered */
    delivered: number;
    /**
     * Newsletter group the message was sent to.<br>
     * A number for the 0 ~ 99 groups, the group name for a named newsletter group.
     */
    group: number | string;
    /**
     * true: mailed to the group's dry address, so it is stored and was sent to nobody. The
     * Newsletters page's Send button, or a ticket's Send newsletter action, sends it later.
     */
    dry?: boolean;
    /** When the Send button or a ticket's Send newsletter action sent it, in ms. Absent on a newsletter that went out by e-mail. */
    sent?: number;
}

export type NewsletterGroup = {
    /** Name of the newsletter group. */
    group: string;
    /**
     * Access group required to subscribe to the group and to read its sent mail.<br>
     * 0 is anyone, 1 is any signed in user, 2 ~ 99 is that access group.
     */
    restriction: number;
    /** Display label of the group. Empty string when none was set. */
    name: string;
    /** Number of subscribers of the group. */
    subscribers: number;
    /**
     * E-Mail address a newsletter for this group is sent to.<br>
     * Empty string when the service has no sender e-mail set.
     */
    endpoint: string;
}

/** The public visibility flags: set when an account is created, the user's own afterwards; never changed by an admin's updateUserAttributes(). */
export type UserVisibilityFlag = 'email_public' | 'phone_number_public' | 'address_public' | 'gender_public' | 'birthdate_public';

export type UserAttributes = {
    /** User's name */
    name?: string;
    /**
     * User's E-Mail for signin.<br>
     * 64 character max.<br>
     * When E-Mail is changed, E-Mail verified state will be changed to false.
     * E-Mail is only visible to others when set to public.
     * E-Mail should be verified to set to public.
     * */
    email?: string;
    /**
     * User's phone number. Format: "+0012341234"<br>
     * Stored as given: phone numbers are not verified (phone verification was removed in 2.3.0).
     * Phone number is only visible to others when set to public.
     * Phone number should be verified to set to public.
     */
    phone_number?: string;
    /** User's address, only visible to others when set to public. */
    address?: string | {
        /**
         * Full mailing address, formatted for display or use on a mailing label. This field MAY contain multiple lines, separated by newlines. Newlines can be represented either as a carriage return/line feed pair ("\r\n") or as a single line feed character ("\n").
         * street_address
         * Full street address component, which MAY include house number, street name, Post Office Box, and multi-line extended street address information. This field MAY contain multiple lines, separated by newlines. Newlines can be represented either as a carriage return/line feed pair ("\r\n") or as a single line feed character ("\n").
        */
        formatted: string;
        // City or locality component.
        locality: string;
        // State, province, prefecture, or region component.
        region: string;
        // Zip code or postal code component.
        postal_code: string;
        // Country name component.
        country: string;
    };
    /**
     * User's gender. Can be "female" and "male".
     * Other values may be used when neither of the defined values are applicable.
     * Only visible to others when set to public.
     */
    gender?: string;
    /** User's birthdate. String format: "1969-07-16", only visible to others when set to public.*/
    birthdate?: string;

    /** Additional string value that can be used freely. This is only accessible to the owner of the account and the admins. */
    misc?: string;
    picture?: string;
    profile?: string;
    website?: string;
    nickname?: string;

    /** User's E-Mail is public when true. E-Mail should be verified. */
    email_public?: boolean;
    /** User's phone number is public when true. */
    phone_number_public?: boolean;
    /** User's address is public when true. */
    address_public?: boolean;
    /** User's gender is public when true. */
    gender_public?: boolean;
    /** User's birthdate is public when true. */
    birthdate_public?: boolean;
}

export type UserProfile = {
    /** Service id of the user account. */
    service: string;
    /** User ID of the service owner. */
    owner: string;
    /** Access level of the user's account. */
    access_group: number;
    /** User's ID. */
    user_id: string;
    /** Country code of where user first signed up from. */
    locale: string;
    /**
    Account approval info and timestamp.
    Comes with string with the following format: "{approver}:{approved | suspended}:{approved_timestamp}"
    
    {approver} is who approved the account:
        [by_master] is when account approval is done manually from skapi admin panel,
        [by_admin] is when approval is done by the admin account with api call within your service.
        [by_skapi] is when account approval is automatically done.
        Open ID logger ID will be the value if the user is logged with openIdLogin()
        This timestamp is generated when the user confirms their signup, or recovers their disabled account.
    
    {approved | suspended}
        [approved] is when the account is approved.
        [suspended] is when the account is blocked by the admin or the master.
    
    {approved_timestamp} is the timestamp when the account is approved or suspended.

     */
    approved: string;
    /**
     * true on a temporary account made with anonymousLogin(): no e-mail, no password, deleted
     * 30 minutes after the visitor's last keep-alive. Absent on every other account.
     */
    anonymous?: boolean;
    /** Last login timestamp(Seconds). */
    log: number;
    /** Shows true when user has verified their E-Mail. */
    email_verified?: boolean;
    /**
     * @deprecated Phone verification was removed in 2.3.0, so nothing sets this any more. An
     * account verified earlier keeps true until its phone number changes.
     */
    phone_number_verified?: boolean;
    /** User's E-Mail is public when true. E-Mail should be verified. */
    email_public?: boolean;
    /** User's phone number is public when true. */
    phone_number_public?: boolean;
    /** User's address is public when true. */
    address_public?: boolean;
    /** User's gender is public when true. */
    gender_public?: boolean;
    /** User's birthdate is public when true. */
    birthdate_public?: boolean;

    /** User's name */
    name?: string;
    /**
     * User's E-Mail for signin.<br>
     * 64 character max.<br>
     * When E-Mail is changed, E-Mail verified state will be changed to false.
     * E-Mail is only visible to others when set to public.
     * E-Mail should be verified to set to public.
     * */
    email?: string;
    /**
     * User's phone number. Format: "+0012341234"<br>
     * Stored as given: phone numbers are not verified (phone verification was removed in 2.3.0).
     * Phone number is only visible to others when set to public.
     * Phone number should be verified to set to public.
     */
    phone_number?: string;
    /** User's address, only visible to others when set to public. */
    address?: string | {
        /**
         * Full mailing address, formatted for display or use on a mailing label. This field MAY contain multiple lines, separated by newlines. Newlines can be represented either as a carriage return/line feed pair ("\r\n") or as a single line feed character ("\n").
         * street_address
         * Full street address component, which MAY include house number, street name, Post Office Box, and multi-line extended street address information. This field MAY contain multiple lines, separated by newlines. Newlines can be represented either as a carriage return/line feed pair ("\r\n") or as a single line feed character ("\n").
        */
        formatted: string;
        // City or locality component.
        locality: string;
        // State, province, prefecture, or region component.
        region: string;
        // Zip code or postal code component.
        postal_code: string;
        // Country name component.
        country: string;
    };
    /**
     * User's gender. Can be "female" and "male".
     * Other values may be used when neither of the defined values are applicable.
     * Only visible to others when set to public.
     */
    gender?: string;
    /** User's birthdate. String format: "1969-07-16", only visible to others when set to public.*/
    birthdate?: string;

    /** Additional string value that can be used freely. This is only accessible to the owner of the account and the admins. */
    misc?: string;
    picture?: string;
    profile?: string;
    website?: string;
    nickname?: string;
};

export type UserPublic = {
    /** Access level of the user's account. */
    access_group: number;
    /** User's ID. */
    user_id: string;
    /** Country code of where user first signed up from. */
    locale: string;
    /**
    Account approval info and timestamp.
    Comes with string with the following format: "{approver}:{approved | suspended}:{approved_timestamp}"
    
    {approver} is who approved the account:
        [by_master] is when account approval is done manually from skapi admin panel,
        [by_admin] is when approval is done by the admin account with api call within your service.
        [by_skapi] is when account approval is automatically done.
        Open ID logger ID will be the value if the user is logged with openIdLogin()
        This timestamp is generated when the user confirms their signup, or recovers their disabled account.
    
    {approved | suspended}
        [approved] is when the account is approved.
        [suspended] is when the account is blocked by the admin or the master.
    
    {approved_timestamp} is the timestamp when the account is approved or suspended.

     */
    approved: string;
    /** true on a temporary account made with anonymousLogin(). Absent on every other account. */
    anonymous?: boolean;
    /** Account created timestamp(13 digit milliseconds). */
    timestamp: number;
    /** Last login timestamp(13 digit milliseconds). */
    log: number;
    /** Number of the user's subscribers. */
    subscribers: number;
    /** Number of subscription the user has made */
    subscribed: number;
    /** Number of the records the user have created. */
    records: number;

    /** User's name */
    name?: string;
    /**
     * User's E-Mail for signin.<br>
     * 64 character max.<br>
     * When E-Mail is changed, E-Mail verified state will be changed to false.
     * E-Mail is only visible to others when set to public.
     * E-Mail should be verified to set to public.
     * */
    email?: string;
    /**
     * User's phone number. Format: "+0012341234"<br>
     * Stored as given: phone numbers are not verified (phone verification was removed in 2.3.0).
     * Phone number is only visible to others when set to public.
     * Phone number should be verified to set to public.
     */
    phone_number?: string;
    /** User's address, only visible to others when set to public. */
    address?: string | {
        /**
         * Full mailing address, formatted for display or use on a mailing label. This field MAY contain multiple lines, separated by newlines. Newlines can be represented either as a carriage return/line feed pair ("\r\n") or as a single line feed character ("\n").
         * street_address
         * Full street address component, which MAY include house number, street name, Post Office Box, and multi-line extended street address information. This field MAY contain multiple lines, separated by newlines. Newlines can be represented either as a carriage return/line feed pair ("\r\n") or as a single line feed character ("\n").
        */
        formatted: string;
        // City or locality component.
        locality: string;
        // State, province, prefecture, or region component.
        region: string;
        // Zip code or postal code component.
        postal_code: string;
        // Country name component.
        country: string;
    };
    /**
     * User's gender. Can be "female" and "male".
     * Other values may be used when neither of the defined values are applicable.
     * Only visible to others when set to public.
     */
    gender?: string;
    /** User's birthdate. String format: "1969-07-16", only visible to others when set to public.*/
    birthdate?: string;

    picture?: string;
    profile?: string;
    website?: string;
    nickname?: string;
};

export type ProgressCallback = (e: {
    status: 'upload' | 'download';
    progress: number; // 0 ~ 100, number of percent completed.
    loaded: number; // Number of bytes loaded.
    total: number; // Total number of bytes to be loaded.
    currentFile?: File, // Only for uploadFiles()
    completed?: File[]; // Only for uploadFiles()
    failed?: File[]; // Only for uploadFiles()
    abort: () => void; // Aborts current data transfer. When abort is triggered during the FileList is on trasmit, it will continue to next file.
}) => void;

/** One file of an uploadFiles() call that storage did not accept. */
export type FileUploadError = {
    /** The File as it was given: the same object that is listed in `failed`. */
    file: File;
    /** The file's name. */
    name: string;
    /**
     * Why it was not stored. `code` is the storage error code ('AccessDenied', 'EntityTooLarge' ...),
     * or 'NETWORK_ERROR', 'TIMEOUT' (see UploadFilesParams.timeout), 'ABORTED' (the progress callback's
     * abort()), 'TOO_MANY_REQUESTS', or 'UPLOAD_FAILED' when storage gave no code. `cause` holds the raw
     * response or rejection, when there was one.
     */
    error: SkapiError;
};

/** One item of postRecords(): the two arguments postRecord() takes, as one object. */
export type PostRecordsItem = {
    /**
     * The record's data, as postRecord()'s first argument: an object, or null. Leave it out (undefined)
     * to keep a record's stored data as it is on an update. Files are not attached here: attach them
     * with uploadFiles() to the saved record.
     */
    data?: Record<string, any> | null;
    /** The record's configuration, as postRecord()'s second argument. */
    config: PostRecordConfig;
};

/** What postRecords() resolves with. `list.length + failed.length` is the number of items given. */
export type PostRecordsResult = {
    /** The records that were saved, in the order their items were given. */
    list: RecordData[];
    /** The items that were not saved, in the order they were given. `index` is the item's position in the input. */
    failed: { index: number; code: string; message: string; }[];
};

/** What uploadFiles() resolves with. */
export type UploadFilesResult = {
    /** Files that are stored. */
    completed: File[];
    /** Files storage did not accept. */
    failed: File[];
    /** Why each file in `failed` was not stored, one entry per file in the same order. Empty when every file was stored. */
    errors: FileUploadError[];
    /** Endpoint of every file, in the order they were given, whether or not it was stored. */
    bin_endpoints: string[];
};

export type UploadFilesParams = {
    /** Record ID of the record to attach the files to. */
    record_id: string;
    /** Callback for upload progress. Useful when building a progress bar. */
    progress?: ProgressCallback;
    /**
     * Milliseconds one file's upload may go with NOTHING moving (no bytes sent, no answer) before it is aborted
     * and counted as failed with the code 'TIMEOUT'; the next file is then uploaded. A slow upload that keeps
     * moving is never cut off, however long it takes. Default 60000 (60 seconds). 0: no limit.
     */
    timeout?: number;
    /**
     * Reject at the first file storage does not accept, with that file's error (a SkapiError, see FileUploadError),
     * instead of resolving with it listed in `failed` and `errors`. The files stored before it stay stored.
     * Default false.
     */
    throwOnFileError?: boolean;
};

export type FetchOptions = {
    /** Maximum number of records to fetch per call */
    limit?: number;
    /** Fetch next batch of data. Will return empty list if there is nothing more to fetch. */
    fetchMore?: boolean;
    /** Result in ascending order if true, decending when false. */
    ascending?: boolean;
    /** Start key to be used to query from the certain batch of fetch. */
    startKey?: { [key: string]: any; };
    /** Callback for database request progress. Useful when building progress bar. */
    progress?: ProgressCallback;
}
export type RequestHistory = {
    id: string; // request id. Format: {stamp}:{entropy}
    status_code: number; // http status code of the request
    response_body: any;
    error?: any;
    created: number; // timestamp of when the request was created, in milliseconds. Set once and never changes.
    updated: number; // timestamp of the last update of the request status (e.g. when the response arrived), in milliseconds.
    executed?: number; // timestamp of when the worker actually BEGAN executing the request, in milliseconds. Distinct from `created`, which is when it was enqueued: a request can wait in the queue first, so `updated - executed` is the execution time while `updated - created` also includes the wait. Absent on a request that has not started yet, and on rows written before the worker recorded it.
    responded?: number; // timestamp of when the destination's response finished arriving, in milliseconds. Recorded once and never moved, unlike `updated`: finalizing a streamed request stores its response later and moves `updated` to that moment, so on a streamed request this is the only field that still says when the response came back. `responded - executed` is how long the call took. Absent on a request that has not settled, on one that failed before any response arrived, and on rows written before the worker recorded it.
    request_body: any;
    expires?: number; // timestamp of when the request history will be deleted in epoch time (seconds).
    status: 'pending' | 'running' | 'resolved' | 'failed';
    queue_name?: string; // queue name if the request is in queue, empty string if the request is not in queue.
    cref?: string; // the "cref" the request was sent with (forwardRequest option), when it was given one.
    // Compact-listing stubs. Present ONLY when the history was fetched with `compact: true`,
    // in which case request_body/response_body are omitted (the full bodies never leave the
    // server); re-fetch without `compact`, or poll the item, when a full body is needed.
    request_text?: string; // stub: first text of the request's LAST user message, truncated. Missing when the request body's shape was unrecognisable.
    response_text?: string; // stub: the head of the response text, truncated.
    response_complete_marker?: boolean; // stub: whether the response carried the indexing completion marker.
    compact?: boolean; // true on items returned by a `compact: true` listing, so consumers know bodies were deliberately omitted rather than empty.
    poll?: (arg?: {
        latency?: number;
        onResponse?: (res:any, meta?: { executed?: number })=>void; // meta.executed is when the worker BEGAN executing the request, in milliseconds, when a running poll tick reported it. "res" is the destination's own answer and carries nothing of skapi's, so request-level facts arrive here instead. Absent for a request that began and ended between two ticks; the same value is on the history item as "executed".
        onError?: (err:any)=>void;
        onStream?: (chunk: string, seq: number)=>void;
    }) => Promise<any>; // function to poll the request status until it settles. The promise resolves with the final result of the request: the third-party API response body when it resolves, or the error payload when it fails. It does not resolve with a RequestHistory item, so "created" and "updated" are not on the polled value. A poll stopped by stopForwardRequestPolling() (or its deprecated alias stopClientSecretPolling()) resolves with { id, status: 'stopped' }. Optional argument "latency" can be used to set the latency of the polling in milliseconds: 1000 or more (a shorter one is refused with INVALID_PARAMETER). Default latency is 1000ms.
}

/** One request as forwardRequestStatus reports it. */
export type ForwardRequestStatus = {
    /** The request id, "stamp:entropy". */
    id: string;
    /** "missing": there is no such request for this caller (never sent, expired, deleted,
     *  or sent by someone else). */
    status: 'pending' | 'running' | 'resolved' | 'failed' | 'cancelled' | 'missing';
    queue?: string;
    /** The request was sent with `stream: true`. */
    stream?: boolean;
    /** The last chunk's sequence, written when a streamed request settles. A reader is
     *  done once its cursor reaches it. (How far a running stream has got is in
     *  forwardRequestRead's `last_seq`.) */
    final_seq?: number;
    /** A stored result exists (read it with forwardRequestRead). */
    has_body?: boolean;
    created?: number;
    updated?: number;
    executed?: number;
    responded?: number;
    cref?: string;
};

/** A forwarded request as forwardRequestRead hands it back. */
export type ForwardRequestEnvelope = {
    id: string;
    status: 'pending' | 'running' | 'resolved' | 'failed' | 'cancelled' | 'missing';
    /** The stored result: the destination's answer, or what forwardRequestFinalize kept. */
    body?: any;
    /** Why it failed. */
    error?: any;
    /** A result is stored but could not be loaded this time; read again later. */
    body_unavailable?: boolean;
    stream?: boolean;
    /** Streamed text after `since`, oldest first, when `since` was given. */
    chunks?: { seq: number; txt: string }[];
    last_seq?: number;
    final_seq?: number;
    /** More chunks are stored than this read returned: read again from the new cursor. */
    more?: boolean;
    created?: number;
    updated?: number;
    executed?: number;
    responded?: number;
    cref?: string;
};

export type DatabaseResponse<T> = {
    list: T[];
    startKey: { [key: string]: any; } | 'end';
    endOfList: boolean;
    startKeyHistory: string[];
}

export type FileInfo = {
    url: string;
    filename: string;
    access_group: number | 'private' | 'public' | 'authorized';
    filesize: number;
    record_id: string;
    uploader: string;
    uploaded: number;
    fileKey: string;
}

export type ConnectionInfo = {
    /** Public project ID (service + owner composed into the two-segment token). Empty when the service has no uuid owner. */
    project_id: string;
    user_ip: string;
    user_agent: string;
    user_location: string;
    service_name: string;
    service_description: string;
    version: string;
    ai_agent: string;
    /**
     * Present only when the instance was created with the `encryption` option and a user is
     * signed in. `code` is the user's encryption recovery code on the FIRST call after it was
     * issued (their first password login with encryption on), and null on every call after
     * that: it is never stored, so it can be shown only once. `message` says what to do.
     * Without a saved code, a forgotten-password reset loses the user's encrypted private data.
     */
    encryption_recovery?: {
        code: string | null;
        message: string;
    };
    conf: {
        freeze_database: boolean;
        prevent_signup: boolean;
        prevent_inquiry: boolean;
        prevent_anonymous: boolean;
        /**
         * BunnyQuery: whether the embeddable chat asks a visitor to sign in first.
         * The SDK does not act on it: public records are readable by everyone.
         * Unrelated to `prevent_anonymous`, which governs anonymous record WRITES.
         */
        require_login?: boolean;
        /**
         * Whether visitors may sign in with a temporary account (anonymousLogin()).
         * Off until the project owner turns it on. Unrelated to `prevent_anonymous`.
         */
        anonymous_login?: boolean;
    }
};

export type Table = {
    table: string;
    number_of_records: string;
    size: number;
    /** When a record in the table was last added, edited, moved to another access group or deleted: 13 digit
     *  timestamp. Missing for a table that has not changed since 2026-12-31. */
    last_updated?: number;
    number_of_records_in_access_group_public?: number;
    number_of_records_in_access_group_private?: number;
    number_of_records_in_access_group_authorized?: number;
    number_of_records_in_access_group_admin?: number;
    [number_of_records_in_access_group_xx: string]: number | string | undefined; // for other access groups
}

export type IndexNumbers = {
    number_of_records: number;
    string_count: number;
    number_count: number;
    boolean_count: number;
    total_number: number;
    total_bool: number;
    average_number: number;
    average_bool: number;
}

export type Index = IndexNumbers & {
    table: string;
    index: string;
    /** The same numbers for each access group you may read that has records with this index:
     *  'public', 'authorized', 'admin', 'private' (your own and those shared with you; for the
     *  project owner everyone's), or the two digits of the group, such as '05'. */
    access_groups?: { [access_group: string]: IndexNumbers };
}

export type Tag = {
    table: string;
    tag: string;
    /** Records with this tag in the access groups you may read: the sum of the counts below. */
    number_of_records: number;
    /** One count per access group that has records with this tag. */
    number_of_records_in_access_group_public?: number;
    number_of_records_in_access_group_authorized?: number;
    number_of_records_in_access_group_admin?: number;
    /** Your own private records and those shared with you. For the project owner: everyone's. */
    number_of_records_in_access_group_private?: number;
    [number_of_records_in_access_group_xx: string]: number | string | undefined; // for other access groups
}

export type UniqueId = {
    unique_id: string;
    record_id: string;
}

export type Subscription = {
    subscriber: string; // User ID of the subscriber.
    subscription: string; // User ID of the user subscribed to.
    timestamp: number;
    blocked: boolean;
    get_feed: boolean; // Records the user posts with upload_to_feed appear in the subscriber's getFeed().
    get_notified: boolean; // The subscriber gets push notifications for records the user posts with notify_subscribers, and for new references to the user's records with notify_referencing_records. Needs subscribeNotification() on the subscriber's device.
    get_email: boolean;
}

/**
 * Comparison operator of a ticket condition row, and of `ip` and `user_agent`. The word forms
 * are normalized to the symbols on registration.
 *
 * - '=' and '!=' compare the way JavaScript's === does: true is not 1 and "1" is not 1.
 * - On two numbers, '>', '>=', '<' and '<=' compare numerically.
 * - On two strings, '>=' means "starts with" and '<=' means "ends with". '>' and '<' use plain string order.
 * - A string against a number (or the reverse), a boolean, null or undefined never passes '>', '>=', '<' or '<='.
 * - With a list value, '=' and the ordering operators pass when any member passes. '!=' passes when the value is none of them.
 */
export type TicketConditionOperator = '=' | '!=' | '>' | '>=' | '<' | '<=' | 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte';

/**
 * One row of a ticket condition list: `headers`, `body`, `params` or `user` of a ticket's
 * condition, the `response` rows of a cond action, or `headers`, `data` or `user` of the
 * response condition Skapi's own rows carry.
 *
 * How a list decides:
 * - Rows on the same key are alternatives: the key passes when any one of them matches.
 * - Every different key that has a match row (a row with an `operator`) must pass. The first key
 *   that does not fails the consumption with CONDITION_FAILED, `detail: { field, keys }`.
 * - A field missing from the request is a mismatch for its key, '!=' included, not an error.
 *   The only rows that pass on a missing field are `= undefined` and `!= null`.
 * - Every row is read, in order. For each key the FIRST matching row wins: its `setValueWhenMatch`
 *   replaces the value (in the data itself where the field exists) and its `placeholder` captures
 *   the result. The later match rows on that key are skipped without being evaluated, so nothing
 *   is re-checked against the replaced value; a later row on another key whose path runs through
 *   the replaced field reads the replacement. A row that does not match captures nothing, so
 *   several rows on one key, each with its own `setValueWhenMatch`, followed by a catch-all row,
 *   work as a lookup table. At the ticket's condition keys and values are literal: `${...}` inside
 *   a row is plain text. In a cond action the key is literal but `value` and `setValueWhenMatch`
 *   may hold `${response...}` and `${placeholder[NAME]}`, resolved before the comparison.
 * - A capture-only row (a `placeholder` and no `operator`) never counts toward passing. It
 *   captures whenever its field exists.
 * - Header names ignore case, and header values are always strings. Query string values are
 *   JSON-parsed when they parse, otherwise they stay strings: `?qty=2` is the number 2 and
 *   `?code=LAUNCH24` the string "LAUNCH24". '=' is strict, so it compares the parsed value: a
 *   `params` row needs `value: 2`, not "2", to match `?qty=2`.
 *
 * null and undefined (`body` and `params` rows only, in a response condition too):
 * - `= null` passes when the field is present and null. `!= null` passes otherwise, a missing field included.
 * - `= undefined` passes when the field is missing. `!= undefined` passes when it is present, null included.
 * - '>', '>=', '<' and '<=' never pass with null or undefined.
 * - undefined is a row with an `operator` and no `value` key, which is what `value: undefined` sends.
 *   A value list may contain null. undefined is only ever a single value.
 */
export type TicketConditionRow = {
    /**
     * Where the row looks, relative to its own list and written without `${ }`:
     * - `body` rows: a path into the request body. "id" is the body's `id`, "order[id]" is `order.id`.
     * - `params` rows: a path into the query string, read the same way.
     * - `response` rows of a cond action: a path into the enclosing action's answer ("body[status]" is a response's body.status, "record_id" a posted record's id); "" is the whole answer as text.
     * - `headers` rows: the header name, matched case-insensitively.
     * - `user` rows: the consumer attribute name.
     *
     * Never templated.
     */
    key: string;
    /** Absent on a capture-only row, which has a `placeholder` and no `value`. */
    operator?: TicketConditionOperator;
    /**
     * A literal, never templated. A list is read as described in TicketConditionOperator.
     * null, a list containing null, and undefined (an `operator` with no `value` key) are for
     * `body` and `params` rows only.
     */
    value?: string | number | boolean | null | undefined | Array<string | number | boolean | null>;
    /** `body` and `params` rows only. When this row is the first matching row of its key, the value at `key` in the request data is replaced by this before anything else reads it. null replaces nothing. */
    setValueWhenMatch?: any;
    /**
     * `body` and `params` rows only. Remembers the value at `key` under this name, and the
     * actions read it as `${placeholder[NAME]}`. A match row captures only when it is the first
     * matching row of its key. A field that is missing captures nothing. Must match
     * ^[A-Za-z_][A-Za-z0-9_]*$.
     */
    placeholder?: string;
}

/**
 * An HMAC signature over the request, computed with a secret shared with the sender. Verified
 * before anything else runs: the `timestamp` (when set) must be an integer within `tolerance` of
 * now, the bytes described by `signed` are signed with the stored secret (`secret_prefix` removed,
 * then decoded per `secret_encoding`), and the result is compared in constant time against every
 * `${signature}` captured from the header. Any failure is a plain mismatch.
 *
 * Templates (`signed`, `timestamp`) are literal text with these tokens: `${body}` (the raw request
 * body exactly as received), `${method}` (the HTTP method, upper case), `${header:Name}` (a request
 * header, case-insensitive; an absent header fails verification) and any capture from `parts` other
 * than `${signature}`. An unknown token is refused at registration. These tokens exist only in
 * the signature templates: they are not the references actions use (see TicketAction).
 *
 * Public-key signature schemes (RSA, ECDSA, Ed25519) are not supported.
 */
export type TicketSignatureCondition = {
    /**
     * The name of a Secret Key of the project, never the secret itself. Must exist at
     * registration. It is only used to verify the signature: no action sends it, and its
     * Destinations do not limit the ticket's req actions. forwardRequest() can still send a
     * Secret Key, so give this one the Destination https://never.invalid.
     */
    secretName: string;
    /** The request header carrying the signature. Case-insensitive. Up to 256 characters. */
    header: string;
    /** Default 'sha256'. */
    algorithm?: 'sha256' | 'sha1' | 'sha512';
    /** How the signature value in the header is encoded. Default 'hex'. */
    encoding?: 'hex' | 'base64';
    /** Splits the header value into items, each trimmed. 1 to 8 characters. Absent: the whole header value is one item. */
    separator?: string;
    /**
     * Patterns matched against each header item, in order; the first whose literal text fits
     * captures the rest. Each pattern is literal text with at most one `${name}` capture (letters,
     * digits and _; not `body` or `method`). `${signature}` may be captured by several items (any one matching passes) and
     * must appear in at least one pattern; any other name becomes a token for the templates (the
     * first capture wins). Items that match no pattern are ignored. Up to 10 patterns of up to 256
     * characters each. Default ["${signature}"].
     */
    parts?: string[];
    /** Template of the signed bytes. Up to 512 characters. Default "${body}". */
    signed?: string;
    /** Template resolving to unix time, in seconds or in milliseconds (a value above 10^12). Up to 512 characters. Absent: no timestamp check. */
    timestamp?: string;
    /** Seconds the timestamp may be away from now, 1 to 86400. Only used with `timestamp`. Default 300. */
    tolerance?: number;
    /** How the stored secret becomes the HMAC key bytes. Default 'raw'. */
    secret_encoding?: 'raw' | 'base64' | 'hex';
    /** Removed from the start of the stored secret before decoding. Up to 64 characters. */
    secret_prefix?: string;
}

/**
 * What a consumption request must look like before the ticket's actions run. The parts are
 * checked in the order listed here and the first part that fails is the reported one. An absent
 * or empty part checks nothing.
 *
 * With `event` the ticket has no endpoint: it runs on the event instead of on a request, and
 * only `body` and `user` rows may stand next to it (see TicketEvent).
 */
export type TicketCondition = {
    /**
     * Run the ticket when something happens in the project, instead of when it is called.
     * See TicketEvent. Fixed when the ticket is created: registering it again with `event`
     * added or removed is refused (delete the ticket and register it again).
     */
    event?: TicketEvent;
    /** Answer HTTP 200 even when the consumption fails. For webhooks that retry on errors. It only changes the status: a failing request still fails. */
    return200?: boolean;
    /** Absent = both allowed. */
    method?: 'GET' | 'POST';
    /** Verified first, over the raw request body. See TicketSignatureCondition. */
    signature?: TicketSignatureCondition;
    /**
     * The caller's IP address. Fails only when none of the listed values passes ('!=': when it
     * is one of them). A value that is empty ("" or []), null or missing checks nothing, and
     * registration drops it.
     */
    ip?: { operator: TicketConditionOperator; value: string | string[] };
    /** The User-Agent header, decided like `ip`. */
    user_agent?: { operator: TicketConditionOperator; value: string | string[] };
    /** Rows against the request headers. See TicketConditionRow. Every row compares with a value: null, or no `value`, is refused. */
    headers?: TicketConditionRow[];
    /** Rows against the request body. Refused when `method` is 'GET': a GET request has no body. */
    /** Rows against the request body ("data" before 2026-10-09; registration still accepts that name and stores "body"). */
    body?: TicketConditionRow[];
    /** Rows against the query string, read on GET and on POST. */
    params?: TicketConditionRow[];
    /**
     * Rows against the consumer's attributes (user_id, email, access_group, ...). Signed requests
     * only: an app user of this project calling consumeTicket() with `auth: true`. A third-party
     * webhook has no session, so a ticket using this always fails for webhooks (AUTH_REQUIRED).
     * The actions read the same attributes as `${user[key]}`. Every row compares with a value:
     * null, or no `value`, is refused.
     */
    user?: TicketConditionRow[];
    /**
     * Record ID the consumer must own or have been granted. Signed requests only, like `user`:
     * a ticket using this always fails for webhooks. The actions read it as `${record_access}`.
     */
    record_access?: string;
}

/**
 * What an event ticket runs on, written as `condition.event`. One event per ticket.
 *
 * - `{ type: 'record_created', table: 'orders' }`: once for each record created in that table,
 *   however it was created (postRecord(), another ticket, the MCP server). `table` is the name
 *   itself, as the app writes it in postRecord(), never a reference.
 * - `{ type: 'user_created' }`: once for each new account of the project, when its user row
 *   appears: at the account's first login, or when an admin creates it. No `table`.
 * - `{ type: 'email_received' }`: once for each e-mail that comes to the project's e-mail alias
 *   (<alias>@<mail domain>). The project needs an e-mail alias. No `table`. A mail from an
 *   address at the mail domain, or one a program wrote by itself (Auto-Submitted, Precedence
 *   bulk, junk or list) is dropped; so is spam. Limit who can start it with a `body` row on
 *   "from_address": the From the e-mail claims, which a sender can forge. A `body` row
 *   "dmarc" = "PASS" keeps out an e-mail whose From fails its domain's DMARC check.
 *
 * The run starts a moment after the event, as a queued run (it counts toward the plan's queued
 * ticket runs), and nothing waits for it: a Respond answers nobody. A new or changed event
 * ticket is live within a minute.
 *
 * What the run reads:
 * - `${body}`: for record_created the record as postRecord() resolves with it (record_id,
 *   user_id, table, data, index, tags, ...); for user_created the profile { user_id, email,
 *   email_verified, name, locale, access_group, approved, timestamp, anonymous }; for
 *   email_received the e-mail { from_address, from_name, to, cc, subject, text, date,
 *   message_id, in_reply_to, references, attachments: [{ name, size, type }], spf, dkim,
 *   dmarc, envelope_from } (text is made from the HTML when the e-mail has no text part; the
 *   whole text, never cut). `spf`, `dkim` and `dmarc` are the receiving server's verdicts as
 *   text ("PASS", "FAIL", "GRAY", "PROCESSING_FAILED"), or null when there is none;
 *   `envelope_from` is the SMTP MAIL FROM address, "" when there is none. `body` rows
 *   of the condition filter on it ("data[status]", "table[access_group]", "email_verified",
 *   "from_address").
 * - `${params}`: { event, event_id, time }, and `data_private`, `data_offloaded` or
 *   `data_omitted` (true) when the record's `data` is withheld and reads null: a private
 *   record, data over 32 KiB, or data that could not be carried with the event.
 * - `${user}` and `user` rows: the user who uploaded the record, or the new user. A record the
 *   project owner uploaded has none, and neither has an e-mail: a `user` row then never
 *   matches, and `${user[...]}` fails with AUTH_REQUIRED.
 * - `${method}` reads "EVENT"; `${ip}` and `${user_agent}` are empty text. There are no
 *   headers: a `${headers[...]}` reference fails the action with PATH_NOT_FOUND.
 *
 * Refused at registration next to `event`: `method`, `signature`, `ip`, `user_agent`,
 * `headers`, `params`, `record_access`, `return200` and `limit_per_user`. In a record_created
 * ticket also: a pstr action at any depth, a req to a ticket URL of the same project, and a req
 * whose scheme or host is a reference (a record it posts could start the ticket again).
 *
 * An event ticket cannot be called: consumeTicket() and its POST and GET links answer
 * EVENT_ONLY. An event that does not pass the `body` and `user` rows runs nothing, costs
 * nothing and is not logged. Delivery is not exactly once and not in order: an event can run
 * twice in rare cases and, more rarely, not at all. Files of a record arrive after
 * record_created, and data the client encrypted cannot be read.
 */
export type TicketEvent =
    | { type: 'record_created'; /** The table's name, written out. */ table: string }
    | { type: 'user_created' }
    | { type: 'email_received' };

/**
 * Skapi's own billing rows only (the super master registers them): the response check a `req`
 * carried before 2026-10-09. Anyone else checks a response with a cond action in the req's
 * Then chain. `headers` rows read the response headers and `data` row keys are paths into the
 * parsed body (they keep that name here: the ticket's own body rows are `body`); `user` and
 * `record_access` check the consumer.
 */
export type TicketResponseCondition = Pick<TicketCondition, 'headers' | 'user' | 'record_access'> & {
    data?: TicketConditionRow[];
};

/**
 * One step of a ticket's action chain. Actions run in order. When an action fails its `err`
 * chain runs and the consumption stops. Nothing is rolled back.
 *
 * `exe` values are templated right before the action runs. Every reference is written inside
 * `${ }`, and text outside `${ }` is always literal, whatever it looks like: "order[id]" is just
 * that text. A value that is exactly one `${...}` keeps the type of what it reads; inside longer
 * text it becomes text (JSON for anything but a string). `$${...}` writes a literal `${...}`.
 * Object keys, condition rows and `setValueWhenMatch` are never templated.
 *
 * | Reference | Reads |
 * |---|---|
 * | `${body}`, `${body[key]}` | The incoming request body (a text body too), or one key of it: `${body[id]}` is the body's `id`, `${body[order][id]}` its `order.id`. Always the incoming body, also in nested actions. |
 * | `${params}`, `${params[key]}` | The incoming query string, or one key of it. |
 * | `${headers[name]}` | An incoming header, name case-insensitive. Authorization and Cookie read "<redacted>". |
 * | `${placeholder[NAME]}` | A value a condition row captured with `placeholder`. |
 * | `${user}`, `${user[key]}` | The signed-in user's attributes. Signed requests only. |
 * | `${ip}`, `${user_agent}`, `${method}` | The caller's IP address, User-Agent and HTTP method. |
 * | `${record_access}` | The record ID the condition's `record_access` names. Signed requests only. |
 * | `${response}`, `${response[key]}` | The answer of the enclosing action, in its Then chain (`actions`) and the `err` chains inside it: the record a pstr posted, the response of a req ({ status, headers, body }), the converted value of a conv, `{ result }` of a calc, the SUCCESS text of acsg, acsr, mail and nlsd. |
 * | `${error}`, `${error[key]}` | In an `err` chain, the failure: `code`, `message`, `detail`, `action` (the act, as its short code) and `path`. |
 * | `${ticket}`, `${ticket[key]}` | This consumption: `id`, `service`, `owner`, `consume_id`, `timestamp` and `hash`. `${ticket[now]}` is the time the value is filled in, in ms like `timestamp`, also in a run that goes on later. |
 * | `${CLIENT_SECRET}` | Reserved. See `secretName` on the req action. |
 *
 * Registration refuses anything else inside `${ }` (an unknown root such as `${id}`, keys under
 * a root that takes none such as `${ip[x]}`, `${placeholder}` or `${headers}` without a key,
 * broken brackets) with a message listing these forms, `${result}` (gone: an answer is read as
 * `${response}` in the action's Then chain, or captured there by a Check answer action), and a reference written
 * where it can never resolve (`${response}` outside a Then chain, `${error}` outside an `err`
 * chain, `${record_access}` when the condition names no record). When the action runs, a
 * reference that does not resolve fails it before it does anything: PATH_NOT_FOUND,
 * PLACEHOLDER_MISSING for a placeholder that was never captured, or AUTH_REQUIRED for `${user}`
 * on a request that is not signed in. Its `err` chain runs and the consumption stops.
 *
 * Every action but resp and cond answers something (the record, the response as { status, headers, body }, a SUCCESS
 * text, the converted value of a conv, `{ result }` of a calc) and may carry a Then chain (`actions`, reading the answer as `${response}`). A Condition
 * action in that chain checks the answer: its `response` rows read it whole (key "") or by key,
 * whatever its shape. `retry: true` on acsg, acsr, pstr, getr, req, mail, nlsd and push tries a failure again,
 * up to 3 more times, 1, 2 and 4 seconds apart, while the time budget holds them; never for a
 * failure inside Then, nor for a refusal waiting cannot change (a bad address, a missing template
 * or newsletter, the month's e-mail sends used up). An e-mail or newsletter already queued is
 * never sent twice: bookkeeping that fails afterwards is a `warning` on the log row, not a failure.
 *
 * `act` is the readable name ('post_record') or its short code ('pstr'). The backend stores and
 * answers the short code (getTickets(), the log, an error's `action.act`) and takes only the
 * short code when a ticket is sent to it directly; the skapi.com dashboard and the MCP server
 * take either and show the readable name. Names: request (req), post_record (pstr), get_records
 * (getr), set_access_group (acsg), grant_record_access (acsr), send_email (mail), send_newsletter
 * (nlsd), send_notification (push), convert (conv), calculate (calc), respond (resp), check_answer (cond).
 */
export type TicketAction =
    | {
        /** Set the access group of a user. Answers the SUCCESS text the grant returns. */
        act: 'set_access_group' | 'acsg';
        exe: {
            /** 1 ~ 99, or "admin", or a reference that gives one when the action runs, such as "${placeholder[GROUP]}". */
            group: number | 'admin' | `${string}\${${string}}${string}`;
            /** Blank = the consumer (signed-in consumption only). The project owner cannot be a target. */
            user_id?: string;
            /** The Then chain, reading the answer as `${response}`. */
            actions?: TicketAction[];
        };
        err?: TicketAction[];
        retry?: boolean;
    }
    | {
        /** Grant private access to a record. Answers the SUCCESS text the grant returns. */
        act: 'grant_record_access' | 'acsr';
        exe: {
            /** A record ID, not a unique ID. */
            record_id: string;
            /** Blank = the consumer. */
            user_id?: string | string[];
            actions?: TicketAction[];
        };
        err?: TicketAction[];
        retry?: boolean;
    }
    | {
        /** Post a record. Everything but `user_id` is the payload postRecord() sends, so the same rules apply. One record in the project can have a `unique_id` at a time: a post with a unique ID that a record already has is refused ('Unique ID "<id>" is already taken.', ACTION_FAILED) and the chain stops there, so a repeated webhook adds no second record. It never updates the record; `record_id` (the record ID or the unique ID) does. Answers the record (RecordData). */
        act: 'post_record' | 'pstr';
        exe: {
            table: string | {
                name: string;
                access_group?: number | 'public' | 'authorized' | 'admin' | 'private';
                subscription?: NonNullable<PostRecordConfig['table']>['subscription'];
            };
            data?: any;
            index?: { name: string; value: string | number | boolean };
            tags?: string[];
            unique_id?: string;
            /** Update instead of create. */
            record_id?: string;
            reference?: string;
            /** Title and body of the push notification sent to the uploader's subscribers when the record is created with table.subscription.notify_subscribers. */
            notification?: { title: string; body: string };
            readonly?: boolean;
            source?: PostRecordConfig['source'];
            /** Post as this user instead of the project owner. */
            user_id?: string;
            /** The Then chain, reading the record as `${response}` (`${response[record_id]}`). */
            actions?: TicketAction[];
        };
        err?: TicketAction[];
        retry?: boolean;
    }
    | {
        /**
         * Read records: the getRecords() query, with the same access rules and errors. Answers what
         * getRecords() resolves with: { list, endOfList, startKey }, each item a RecordData.
         * At least one of `record_id`, `unique_id`, `table` and `reference`. Every value but
         * `actions` is templated, and a value that is one whole reference keeps its type
         * ("limit": "${body[limit]}" stays a number, "startKey": "${body[startKey]}" an object).
         *
         * - A query that matches nothing is a success: `list` is [] and the chain goes on. To stop
         *   there, check the key "list[0][record_id]" with a Check answer action in the Then chain.
         * - A read by `record_id` or `unique_id` of a record that does not exist fails with
         *   ACTION_FAILED, `detail: { code: 'NOT_EXISTS' }`, and is not retried.
         * - A ticket has no key to open a private record with, so there is no `private_key`.
         */
        act: 'get_records' | 'getr';
        exe: {
            /** One record, by its record ID. */
            record_id?: string;
            /** One record, by its unique ID. */
            unique_id?: string;
            /**
             * A table, as a name or as { name, access_group?, subscription? }. A plain name is read as
             * { name }: unlike pstr, no access group is filled in. `index` and `tag` need the access group.
             */
            table?: string | {
                name: string;
                access_group?: number | 'public' | 'authorized' | 'admin' | 'private';
                /** A user ID: the subscription records of that user. */
                subscription?: string;
            };
            /** The records that reference this record ID or unique ID. */
            reference?: string;
            index?: {
                name: string | '$updated' | '$uploaded' | '$referenced_count' | '$user_id';
                value: string | number | boolean;
                condition?: Condition;
                range?: string | number | boolean;
            };
            tag?: string;
            /** How many records at most. Default 50. */
            limit?: number | string;
            ascending?: boolean | string;
            /** The `startKey` of an earlier answer: the read goes on after it. */
            startKey?: { [key: string]: any } | string;
            /**
             * Read as this user instead of the project owner: the answer holds what that user's own
             * getRecords() would. Absent, the project owner reads; a private record of a user then
             * comes back with `data` as { "__is_private__": null } unless the owner was given access.
             */
            user_id?: string;
            /** The Then chain, reading the answer as `${response}` (`${response[list][0][data]}`). */
            actions?: TicketAction[];
        };
        err?: TicketAction[];
        retry?: boolean;
    }
    | {
        /** HTTP request with a nested chain on its response. Answers the whole response: { status, headers, body }. */
        act: 'request' | 'req';
        exe: {
            /**
             * http:// or https:// with a hostname, such as "https://api.example.com/orders/${body[id]}".
             * The scheme is always written out, so a URL that is one whole reference is refused.
             * No IP literal, no userinfo, never under the api domain. Redirects are not followed.
             * A value put into the URL with `${...}` is percent-encoded, so it cannot add path
             * segments or query parameters ("." and ".." are refused). `${CLIENT_SECRET}` is
             * never allowed here. Sent as a browser sends it: a hostname outside ASCII is
             * IDNA-encoded, a tab or line break is removed, and in the path and query a space,
             * any other control character and every character outside ASCII is percent-encoded.
             */
            url: string;
            /** Default GET. Any other method name is refused. */
            method?: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS';
            /**
             * The name of a Secret Key of the project, never the secret itself. Must exist at
             * registration. Never templated.
             *
             * - `${CLIENT_SECRET}` in this action's `headers`, `data` and `params` values is
             *   replaced by the key's value, server side, when the call is sent. It is refused
             *   anywhere else: in the url, in other actions, in a req without `secretName`, in
             *   header names or object keys, and in condition rows. Text in the incoming request
             *   that reads "${CLIENT_SECRET}" is never expanded.
             * - The url's scheme and host must be written out: no "${...}" before the path.
             * - When the key has Destinations, the call must go to one of them, or it fails with
             *   REQUEST_FAILED, `detail: { reason: 'refused_address' }`. A req without
             *   `secretName` is not limited.
             * - The value is never logged. A copy in the answer or an error, as sent or escaped
             *   up to three times over (percent, backslash or HTML escapes; each level in one
             *   notation), reads "${CLIENT_SECRET}" instead. An answer of any size is read whole
             *   and still parses as JSON; reading a very long answer can run out of the
             *   ticket's time, which fails with REQUEST_FAILED, `detail: { reason: 'timeout' }`.
             *   A key that no longer exists fails with
             *   REQUEST_FAILED, `detail: { reason: 'secret_missing', secretName }`.
             */
            secretName?: string;
            /**
             * Request headers, values templated. Two headers are the engine's own, and
             * registration refuses either one, in any case and with any surrounding spaces:
             * Host (always the url's host) and X-Skapi-Ticket (every call carries
             * `X-Skapi-Ticket: <service id>/<ticket id>`).
             *
             * A name must be ASCII, with no ":", line break or NUL. A value cannot hold a line
             * break, NUL or a character outside Latin-1 (send such values in the body).
             * - Registration refuses a name that breaks this rule, and a value whose text outside
             *   its `${...}` references breaks it, so a header the call could never send is not
             *   saved.
             * - A value that breaks it only once templated fails the call with REQUEST_FAILED,
             *   `detail: { reason: 'invalid_header', header }`, before anything is sent.
             *
             * Each message names the header, never its value.
             */
            headers?: { [name: string]: string };
            /**
             * The body of a POST, PUT or PATCH; no other method sends one. Sent as JSON when a content-type header
             * says application/json, else form encoded. In a form body a nested value is sent under
             * bracket keys: { metadata: { user_id: "u1" } } goes out as metadata[user_id]=u1, and
             * { items: [{ price: "p" }] } as items[0][price]=p. A flat key written with brackets
             * ("metadata[user_id]") still works, and a list of plain values still repeats its key
             * (a=1&a=2). A form body nested deeper than 32 levels, or one that is a list, is not
             * sent: the action fails with REQUEST_FAILED. `params` is different: a nested value
             * there is sent as JSON text.
             */
            data?: any;
            /** Query string. */
            params?: { [key: string]: any };
            /**
             * Seconds each HTTP call of this request may take, 1 to 300, written out. Default 10.
             * A run a caller waits on has 25 seconds in all; a run in the background (an event run,
             * a call that waited in line, the rest of a chain after a Respond) has 300. A call never
             * waits longer than the run has left.
             * A call that takes longer fails with REQUEST_FAILED, `detail: { reason: 'timeout' }`.
             */
            timeout?: number;
            /** Legacy. Registration moves these rows to the end of `condition.data`. */
            match?: TicketConditionRow[];
            /** Skapi's own billing rows only. A response check is a Check answer action (cond) in `actions`, whose `response` rows read the answer. */
            condition?: TicketResponseCondition;
            /**
             * Nested chain, run on an answer below 300. It reads the response as `${response}`:
             * `${response[status]}`, `${response[headers][content-type]}` (header names in
             * lowercase) and `${response[body][key]}`, while `${body}` is still the incoming
             * request body. A cond in it checks the response. Any action can nest, including
             * another req with its own `secretName`.
             */
            actions?: TicketAction[];
        };
        err?: TicketAction[];
        retry?: boolean;
    }
    | {
        /**
         * Send e-mail: one e-mail from a CUSTOM template of the project (the Custom tab of the
         * Automated Emails page) to one address, from the project's alias. Counts as one e-mail
         * send (the plan's monthly sends, the Free owner cap and the complaint shutoff apply; a
         * refusal is QUOTA_EXCEEDED). Give exactly one of `to` and `user_id`.
         *
         * With `to` it answers "SUCCESS: E-mail sent to <address>."
         *
         * Every e-mail carries the header `Auto-Submitted: auto-replied` when it answers an e-mail
         * (`in_reply_to` is given, or the ticket runs on email_received), else
         * `Auto-Submitted: auto-generated`, so a mail program's own auto-reply does not answer it.
         *
         * With `user_id` the e-mail goes to that user's own verified address, and the answer never
         * holds the address: "SUCCESS: E-mail sent to the user.", or, when nothing was sent,
         * "SUCCESS: No e-mail sent. The user has no verified e-mail address." (no such user in
         * the project, no address, or an address that is not verified). That is a success: the
         * chain goes on and no e-mail send is counted.
         */
        act: 'send_email' | 'mail';
        exe: {
            /** The template's ID, as the Custom tab and the upload reply show it. Literal; it must be stored when the ticket is registered. */
            template: string;
            /**
             * The recipient: one address, or a reference that gives one, such as "${user[email]}". An address read
             * from the request ("${body[email]}") lets any caller send this template to any address. Not with
             * `user_id`. Letter case is kept. An address with spaces at either end once filled in fails the
             * action (ACTION_FAILED, INVALID_PARAMETER: '"to" has spaces around it. Trim the address before it
             * reaches the ticket.'), and is not retried.
             */
            to?: string;
            /**
             * The recipient as a user of the project: a user ID, or a reference that gives one, such as
             * "${body[metadata][user_id]}". Not with `to`. A value that is not a user ID when the action runs
             * fails it (ACTION_FAILED, INVALID_PARAMETER).
             */
            user_id?: string;
            /**
             * Values for the placeholders the template carries, by name: { "order": "${body[order][id]}" } fills
             * ${order}. Templated. "service_name" and "email" (the recipient) are filled by default and may be
             * overwritten here; with `user_id`, "name" (the user's name, "" when none) is filled too. Up to 30.
             */
            placeholders?: { [name: string]: string | number | boolean };
            /**
             * Makes the e-mail a reply in a conversation: one message ID, such as "${body[message_id]}" in an
             * email_received ticket. Sets the In-Reply-To header. Templated; empty sets nothing. When the
             * action runs its first message ID is used, and a value with none sets no header. Pair it with a
             * template subject such as "Re: ${subject}" and placeholders { subject: "${body[subject]}" }.
             */
            in_reply_to?: string;
            /** The References header: message IDs separated by spaces, such as "${body[references]} ${body[message_id]}". Templated. The In-Reply-To ID when not given. What is not a message ID is left out. */
            references?: string;
            /**
             * The Reply-To: one address, or a reference that gives one. Templated, and checked like `to`
             * (spaces at either end fail the action). Without it the Reply-To is the project's e-mail
             * address, the owner's. The From is always the project's alias.
             */
            reply_to?: string;
            actions?: TicketAction[];
        };
        err?: TicketAction[];
        retry?: boolean;
    }
    | {
        /**
         * Send newsletter: a stored newsletter of a group, dry or already sent, to every subscriber of the
         * group, the way an e-mailed newsletter goes out (one e-mail send per subscriber, same gates).
         * Answers "SUCCESS: Newsletter sent to the subscribers of <group>."
         */
        act: 'send_newsletter' | 'nlsd';
        exe: {
            /** "public", "authorized", a number from 2 to 99, or a named group. Literal. */
            group: 'public' | 'authorized' | number | string;
            /** The newsletter's message_id (getNewsletters()). Literal; it must be stored under the group when the ticket is registered. */
            newsletter: string;
            actions?: TicketAction[];
        };
        err?: TicketAction[];
        retry?: boolean;
    }
    | {
        /**
         * Send notification: a push notification to users of the project, on every device each of them
         * registered with subscribeNotification(). The notification is queued and there is no delivery
         * receipt: a user with no registered device gets nothing, and that is not a failure.
         * Answers "SUCCESS: Notification queued."
         */
        act: 'send_notification' | 'push';
        exe: {
            /** One user ID, a list of them, or a reference that gives either, such as "${placeholder[BUYER]}". */
            user_id: string | string[];
            /** The notification's title. Templated. */
            title: string;
            /** The notification's text. Templated. */
            body: string;
            actions?: TicketAction[];
        };
        err?: TicketAction[];
        retry?: boolean;
    }
    | {
        /**
         * Convert: one value into base64 or JSON text, or back, or form text into an object. Answers the
         * converted value, read as `${response}` in its Then chain (`${response[key]}` for parsed JSON
         * or a form). A value it cannot
         * convert fails the action with ACTION_FAILED (detail code INVALID_PARAMETER); the message never
         * holds the value. Never retried.
         */
        act: 'convert' | 'conv';
        exe: {
            /** Any JSON, templated: a value that is one whole reference keeps its type. Required (null is a value). */
            value: any;
            /**
             * Literal. "base64" | "base64url": the value as UTF-8 text, encoded (base64url: URL-safe, no
             * padding); a value that is not text is written as compact JSON text first.
             * "text_from_base64" | "text_from_base64url": the text a base64 value holds (padding optional,
             * whitespace ignored; it must be UTF-8 text). "value_from_json": the value a JSON text holds; only text is
             * parsed, and a value already parsed (such as ${body} or ${response[body]}) is answered as it is. "json_text": the value as compact JSON text.
             * "value_from_form": the object a form text (application/x-www-form-urlencoded, such as the ${body} of a
             * form-encoded webhook) holds. "+" is a space; values stay text; a name with bracket keys nests
             * ("a[b]=1" is { a: { b: "1" } }, "a[0]=x" a list), up to 32 levels; a name given more than once,
             * or ending in "[]", is a list. The value must be text.
             */
            to: 'base64' | 'base64url' | 'text_from_base64' | 'text_from_base64url' | 'value_from_json' | 'json_text' | 'value_from_form';
            actions?: TicketAction[];
        };
        err?: TicketAction[];
    }
    | {
        /**
         * Calculate: arithmetic on numbers, number text and dates. Answers `{ result: number }`, read
         * as `${response[result]}` in its Then chain; a Check answer row on the key "result" compares
         * it as a number. Values are read loosely: numbers; true and false as 1 and 0; null and empty
         * text as 0; text holding a number ("42", " -3.5 ", "1e3", "1,234.50"); an ISO 8601 date or
         * time as milliseconds since the epoch (UTC when it names no zone), to compare with
         * `${ticket[now]}` or a record's `uploaded`. A list is spread into its members, so "add" sums
         * one. The arithmetic is decimal (0.1 + 0.2 is 0.3), and a whole result is a whole number.
         * An object, other text, a division by zero or a result too large fails the action with
         * ACTION_FAILED (detail code INVALID_PARAMETER); the message names the value's place
         * (`values[1]`), never the value. Never retried.
         */
        act: 'calculate' | 'calc';
        exe: {
            /**
             * Literal. "add": the sum. "subtract": the first value minus the others. "multiply".
             * "divide": the first value divided by the others. "remainder": what is left after
             * dividing, with the sign of the first value (like JavaScript's %). "min", "max".
             * "abs", "floor", "ceil": one value. "round": a value and, if you like, the number of
             * decimal places (negative rounds to tens, hundreds...); halves round away from zero
             * (2.5 is 3, -2.5 is -3). "count": how many items one list holds (an object: how many
             * keys); its `values` is that list, written out or one whole reference such as
             * "${response[list]}" (not inside a list, which would count 1); text, a number, true,
             * false and null fail. Also accepted, and stored as the name: "+", "-", "*", "/",
             * "%", "sum", "mod", "modulo", "minimum", "maximum", "ceiling".
             */
            op: 'add' | 'subtract' | 'multiply' | 'divide' | 'remainder' | 'min' | 'max' | 'abs' | 'round' | 'floor' | 'ceil' | 'count' | '+' | '-' | '*' | '/' | '%' | 'sum' | 'mod' | 'modulo' | 'minimum' | 'maximum' | 'ceiling';
            /**
             * The values: a list, or one value. Each is written out or a reference, templated: a value
             * that is one whole reference keeps its type, and a list it gives is spread. A value written
             * out must read as a number when the ticket is registered.
             */
            values: any;
            actions?: TicketAction[];
        };
        err?: TicketAction[];
    }
    | {
        /**
         * Respond: answers the consumer now, then stops or goes on. One per run: a second Respond
         * on a path that already answered is refused at registration, and ALREADY_RESPONDED when
         * it runs. consumeTicket() resolves with the body (or the receipt) when the status is below
     * 400, and rejects with a SkapiError at 400 or higher.
         */
        act: 'respond' | 'resp';
        exe: {
            /** The HTTP status, 100 to 599, or a reference. Default 200. An error status is still an answer, not a failure. */
            status?: number | string;
            /** Any JSON, templated; absent: the receipt { tkid, hash }. A `stage` key is refused (that is how an error is told apart). */
            body?: any;
            /**
             * What happens after the answer. Absent or "stop": the rest of the chain does not run.
             * "0m": goes on at once, in the background. "<n>m" | "<n>h" | "<n>d" (n >= 1): goes on
             * after that delay, rounded to the nearest whole minute (the run starts a few seconds
             * after that :00, so a repeating chain keeps its grid). A number: a time in ms since the epoch, to the second
             * (a literal in the past is refused at registration; a templated one goes on at once).
             * A run that goes on counts toward the plan's queued ticket runs for the month; Free and
             * Standard stop at theirs (QUOTA_EXCEEDED), Premium is billed past it.
             */
            resume?: 'stop' | '0m' | `${number}m` | `${number}h` | `${number}d` | number | string;
        };
        err?: TicketAction[];
    }
    | {
        /**
         * Check answer: rows on the answer of the action whose Then chain this is, under the
         * rules of the ticket's own condition rows. A key no row matches fails the chain here with
         * CONDITION_FAILED (the enclosing action's `err` chain runs). Answers nothing. Inside a
         * Then chain only.
         */
        act: 'check_answer' | 'cond';
        exe: {
            /**
             * Rows on the answer of the action whose Then chain this Condition is in, whatever its shape: a key is
             * a path in the answer ("record_id" on a posted record, "body[status]" or "headers[content-type]" on a
             * response), "" the whole answer as text. `value` and `setValueWhenMatch` may hold `${response...}` and
             * `${placeholder[NAME]}`, resolved right before the comparison; any other reference is refused. A row's
             * placeholder captures the replaced value when the row has one. A key no row matches fails the chain
             * here with CONDITION_FAILED. Inside a Then chain only; answers nothing.
             */
            response: TicketConditionRow[];
        };
        err?: TicketAction[];
    };

/** What a consumption answers when no Respond action composes the answer. */
export type TicketReceipt = {
    ticket_id: string;
    /** Id of this consumption: base62 of the timestamp in milliseconds, followed by 4 random characters. */
    consume_id: string;
    /** The consumer. The user id on the signed-in endpoint, else "<ip>(<user agent>)". */
    user_id: string;
    /** Always false here: dry runs go through the check URL, which consumeTicket() never calls. */
    is_test: boolean;
    /** When the consumption happened, in milliseconds. Decoded from consume_id. */
    timestamp: number;
    /** Proof string of the consumption. */
    hash: string;
    /**
     * true when the ticket has a concurrency setting, every slot was taken and the call was put
     * in the ticket's line: the receipt came back at once (HTTP 202, or 200 under return200) and
     * the chain runs when its turn comes, first in first out. A Respond of the chain reaches
     * nobody then. See https://docs.skapi.com/tickets/introduction.html#one-at-a-time-concurrency
     */
    queued?: true;
    /** The call's place in the line, 1 = next; set with `queued`. */
    position?: number;
};

/** An issued ticket as getTickets() and registerTicket() return it. */
export type Ticket = {
    ticket_id: string;
    description?: string;
    /** Remaining consumptions. Absent = unlimited. */
    count?: number;
    /** Absolute expiry in ms since epoch. Absent = never. */
    time_to_live?: number;
    /** true = once per user, n = n times. Absent or 0 = unlimited. Only enforced for signed-in consumers. Never set on an event ticket (`condition.event`). */
    limit_per_user?: boolean | number;
    /** Created at (ms). */
    timestamp: number;
    /** Last registered at (ms). */
    updated?: number;
    condition?: TicketCondition;
    actions?: TicketAction[];
    /** false while the ticket is switched off: it answers TICKET_DISABLED and its queued runs are skipped. */
    enabled?: boolean;
    /** Queued runs of the ticket that have not run yet: the rest of a chain that a Respond with a `resume` left for later. Absent = none counted. */
    queued?: number;
    /** When the most recently queued run is due, in ms since the epoch. */
    queued_due?: number;
    /**
     * How many consumptions of the ticket may be in flight at once, 1 to 100. Absent = unlimited.
     * In flight: running now, or answered with a Respond whose rest still waits to go on (the
     * wait holds its slot). A ticket that calls its own endpoint (a closed loop) should always
     * have 1: while it runs, every other request gets TICKET_BUSY whatever `when_full` says, so
     * one loop can never become two. Without the setting every extra call to its endpoint starts
     * another copy that re-queues itself forever, multiplying the chain's calls, posts and queued
     * runs until the ticket is switched off. See https://docs.skapi.com/tickets/introduction.html#one-at-a-time-concurrency
     */
    concurrency?: number;
    /**
     * What a call gets when every slot is taken: 'queue' (the default) puts it in the ticket's
     * line and answers a receipt with `queued: true`; 'refuse' fails it with TICKET_BUSY. A ticket
     * whose actions call its own endpoint keeps its line to itself: only its own next round may
     * wait, an outside call is refused even under 'queue'. The setting has no effect on such a
     * ticket.
     */
    when_full?: 'queue' | 'refuse';
    /** Consumptions in flight now (slots in use). Returned to the project owner when `concurrency` is set. */
    running?: number;
    /** Consumptions waiting in the line. Returned to the project owner when `concurrency` is set. */
    waiting?: number;
    /** true when the ticket's actions hold a req to its own endpoint (a ticket that keeps itself going). */
    self_calling?: boolean;
    /**
     * true on a ticket saved before this release (the dashboard marks it "previous rules"). It
     * keeps running by the rules it was saved with until it is registered again, which applies
     * the current rules. `condition` and `actions` are shown converted to the current format.
     * Returned to the project owner only. See
     * https://docs.skapi.com/deprecated/deprecated.html#tickets-saved-before-this-release
     */
    legacy?: boolean;
    /**
     * The rules the ticket was saved under. 2: an HTTP request's answer is the whole response
     * ({ status, headers, body }). Absent on a ticket saved before 2026-10-09: its req actions
     * keep answering the body alone, as it was written to read them, until it is registered
     * again (the dashboard moves such references under [body] when the ticket is opened).
     * Returned to the project owner. See
     * https://docs.skapi.com/deprecated/deprecated.html#a-request-s-answer-was-its-body
     */
    rules_version?: number;
}

export type TicketErrorCode =
    | 'INVALID_SERVICE'
    | 'SERVICE_DISABLED'
    | 'TICKET_NOT_FOUND'
    | 'TICKET_EXPIRED'
    | 'TICKET_EXHAUSTED'
    | 'USER_LIMIT_REACHED'
    | 'ISSUER_CANNOT_CONSUME'
    | 'AUTH_REQUIRED'
    | 'METHOD_NOT_ALLOWED'
    | 'CONDITION_FAILED'
    | 'PATH_NOT_FOUND'
    | 'PLACEHOLDER_MISSING'
    | 'REQUEST_FAILED'
    | 'TIMEOUT'
    | 'ACTION_FAILED'
    | 'ACTION_FORBIDDEN'
    | 'QUOTA_EXCEEDED'
    | 'ALREADY_RESPONDED'
    | 'TICKET_BUSY'
    /** The ticket runs on an event (`condition.event`) and cannot be called. */
    | 'EVENT_ONLY'
    | 'INTERNAL_ERROR';

/**
 * The body a consume endpoint answers with when the consumption fails, and the `cause` of the
 * SkapiError consumeTicket() rejects with. A success body never has `stage`; an error body
 * always does, also when the ticket answers HTTP 200 (`return200`).
 */
export type TicketError = {
    code: TicketErrorCode;
    /** Human readable, one sentence. */
    message: string;
    stage: 'ticket' | 'condition' | 'action';
    /** Only when stage is "action": the action that failed (`act` is its short code, such as "pstr") and its place in the chain, such as "actions[1].err[0]". */
    action?: { act: TicketAction['act']; path: string };
    /**
     * Code specific, JSON safe. For example { expired_at } on TICKET_EXPIRED, and { field, keys }
     * on CONDITION_FAILED, where `field` is the part that failed ("data", "headers", ...) and
     * `keys` the row keys that did not pass. `field` is "loop" when the request was sent by a
     * ticket's own req action (a ticket cannot consume a ticket).
     *
     * REQUEST_FAILED carries { status, body } for an answer of 300 or above (`body` is the parsed
     * answer, or the first 4 KB of its text when longer, compact JSON for a JSON answer, with a
     * Secret Key the req sent replaced by the text "${CLIENT_SECRET}"), { reason } with reason
     * "timeout", "refused_address" or "connection", { reason: "invalid_header", header } for a
     * header that cannot be sent, or { reason: "secret_missing", secretName }.
     */
    detail?: { [key: string]: any };
    ticket_id: string;
}