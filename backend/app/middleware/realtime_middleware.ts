import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import db from '@adonisjs/lucid/services/db'
import { channelRecipients, publish } from '#services/realtime'

export default class RealtimeMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    if (ctx.request.method() !== 'POST' || ctx.request.url().endsWith('/messages')) {
      return next()
    }

    let id = Number(ctx.params.id)

    if (!id && ctx.request.url().includes('/channels')) {
      const name = ctx.request.input('name')

      if (typeof name === 'string') {
        const channel = await db.from('channels').where('name', name.trim().toLowerCase()).first()
        id = channel?.id
      }
    }

    const before = id ? await channelRecipients(id) : []

    await next()

    if (ctx.response.getStatus() >= 300) {
      return
    }

    try {
      if (ctx.request.url().includes('/channels') && !id) {
        id = ctx.response.getBody()?.data?.id
      }

      const after = id ? await channelRecipients(id) : []

      publish([...before, ...after, ctx.auth.getUserOrFail().id], 'channelsChanged', {})
    } catch (error) {
      // Dáta už sú uložené; výpadok oznamovania nesmie zmeniť úspešný POST na chybu.
      ctx.logger.error({ err: error }, 'WebSocket notification failed')
    }
  }
}
