import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('users', (table) => {
      table.integer('offline_since_message_id').nullable()
    })

    this.defer(async (db) => {
      const [{ latest }] = await db.from('messages').max('id as latest')
      await db
        .from('users')
        .where('status', 'offline')
        .update({ offline_since_message_id: latest ?? 0 })
    })
  }

  async down() {
    this.schema.alterTable('users', (table) => {
      table.dropColumn('offline_since_message_id')
    })
  }
}
