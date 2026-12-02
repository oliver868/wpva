import { shallowRef, watch } from 'vue'
import { Socket } from '@rlanz/socket/client'
import { state, refreshChannels, receiveMessages, setUser } from './chat.js'
import { post, request } from './api.js'
import { startMessageNotifications } from './notifications.js'

// aktuálne spojenie (null, kým nie je používateľ prihlásený)
export const realtimeSocket = shallowRef(null)

function isOffline() {
  return state.users[state.me]?.status === 'offline'
}

// stavová lišta „píše…“ pre jeden kanál
export function joinTyping(channelId, onTyping) {
  const channel = realtimeSocket.value.channel('channels/:id', { id: String(channelId) })

  channel.listen('typing', data => {
    // v stave offline neprichádza nič
    if (!isOffline()) {
      onTyping(data)
    }
  })

  channel.subscribe().catch(() => {})

  function send(text) {
    if (channel.active) {
      channel.send('typing', { text: isOffline() ? '' : text })
    }
  }

  return {
    send,
    stop() {
      send('')
      channel.unsubscribe().catch(() => {})
    }
  }
}

export function startRealtime($q, openChannel) {
  const socket = new Socket()
  const account = socket.channel('users/:id', { id: String(state.profile.id) })
  realtimeSocket.value = socket
  const notifications = startMessageNotifications($q, openChannel)

  const lastSeen = new Map()
  let active = true
  let catchingUp = false
  let needsCatchUp = false

  const stopChannels = watch(
    () => state.channels,
    channels => {
      const joined = channels.filter(item => item.members.includes(state.me))
      const ids = new Set(joined.map(item => item.id))

      for (const id of lastSeen.keys()) {
        if (!ids.has(id)) {
          lastSeen.delete(id)
        }
      }

      for (const channel of joined) {
        if (!lastSeen.has(channel.id)) {
          lastSeen.set(channel.id, channel.latestMessageId)
        }
      }
    },
    { immediate: true, flush: 'sync' }
  )

  function deliver(channel, messages) {
    receiveMessages(channel.id, messages)

    for (const message of messages) {
      if (message.id > lastSeen.get(channel.id)) {
        lastSeen.set(channel.id, message.id)
        notifications.notify(channel, message)
      }
    }
  }

  async function catchUp() {
    if (!active) {
      return
    }

    if (catchingUp) {
      needsCatchUp = true
      return
    }

    catchingUp = true
    needsCatchUp = false

    try {
      if (!(await refreshChannels())) {
        needsCatchUp = true
        return
      }

      for (const channel of state.channels) {
        // offline používateľ správy nenačítava, dostane ich po prepnutí na online
        if (!active || isOffline() || !lastSeen.has(channel.id)) {
          continue
        }

        let messages
        do {
          const { status, body } = await request(
            `channels/${channel.id}/messages?after=${lastSeen.get(channel.id)}`
          ).catch(() => ({}))

          if (status !== 200) {
            needsCatchUp = true
            break
          }

          messages = body.data
          deliver(channel, messages)
        } while (messages.length === 100)
      }
    } finally {
      catchingUp = false
    }
  }

  account.listen('messageCreated', async ({ channelId, message }) => {
    if (!active || isOffline()) {
      return
    }

    const channel = state.channels.find(
      item => item.id === channelId && item.members.includes(state.me)
    )

    if (!channel) {
      await catchUp()
      return
    }

    deliver(channel, [message])
  })

  account.listen('channelsChanged', () => {
    void refreshChannels()
  })

  // iný používateľ zmenil stav (alebo zavrel / otvoril aplikáciu)
  account.listen('statusChanged', ({ nick, status }) => {
    if (active && nick !== state.me) {
      setUser(nick, { status })
    }
  })

  // svoj stav uložíme na server; po prepnutí na online sa kanály aktualizujú
  const stopStatus = watch(
    () => state.users[state.me]?.status,
    async status => {
      try {
        const { status: code } = await post('account/status', { status })

        if (code !== 204) {
          throw new Error()
        }
      } catch {
        $q.notify('Stav sa nepodarilo uložiť. Skús to znova.')
        return
      }

      if (status === 'online') {
        await catchUp()
      }
    }
  )

  const stopState = socket.onStateChange(async status => {
    if (status === 'connected' && active) {
      await account.subscribe().catch(() => {})
      await catchUp()
    }
  })

  void refreshChannels()
  void socket.connect().catch(() => {})

  const retry = window.setInterval(() => {
    if (!socket.connected || needsCatchUp) {
      void catchUp()
    }
  }, 500)

  return () => {
    active = false

    window.clearInterval(retry)
    stopState()
    stopChannels()
    stopStatus()
    notifications.stop()
    socket.disconnect()
    realtimeSocket.value = null
  }
}
