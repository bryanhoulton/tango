import type { Migration, SchemaSnapshot } from '@tango-ts/migrations'

export const migration: Migration = {
  "name": "0001_initial",
  "operations": [
    {
      "kind": "createTable",
      "table": {
        "name": "tango_realtime_events",
        "columns": {
          "id": {
            "name": "id",
            "type": "bigint",
            "nullable": false,
            "hasDefault": true,
            "autoIncrement": true,
            "primaryKey": true,
            "unique": false
          },
          "channel": {
            "name": "channel",
            "type": "varchar",
            "nullable": false,
            "hasDefault": false,
            "autoIncrement": false,
            "primaryKey": false,
            "unique": false,
            "maxLength": 64
          },
          "action": {
            "name": "action",
            "type": "varchar",
            "nullable": false,
            "hasDefault": false,
            "autoIncrement": false,
            "primaryKey": false,
            "unique": false,
            "maxLength": 16
          },
          "objectId": {
            "name": "objectId",
            "type": "varchar",
            "nullable": false,
            "hasDefault": false,
            "autoIncrement": false,
            "primaryKey": false,
            "unique": false,
            "maxLength": 128
          },
          "data": {
            "name": "data",
            "type": "json",
            "nullable": true,
            "hasDefault": false,
            "autoIncrement": false,
            "primaryKey": false,
            "unique": false
          },
          "createdAt": {
            "name": "createdAt",
            "type": "datetime",
            "nullable": false,
            "hasDefault": true,
            "autoIncrement": false,
            "primaryKey": false,
            "unique": false,
            "autoNowAdd": true
          }
        },
        "primaryKey": [
          "id"
        ],
        "uniques": [],
        "foreignKeys": []
      }
    }
  ]
}

export const snapshotAfter: SchemaSnapshot = {
  "version": 1,
  "tables": {
    "tango_realtime_events": {
      "name": "tango_realtime_events",
      "columns": {
        "id": {
          "name": "id",
          "type": "bigint",
          "nullable": false,
          "hasDefault": true,
          "autoIncrement": true,
          "primaryKey": true,
          "unique": false
        },
        "channel": {
          "name": "channel",
          "type": "varchar",
          "nullable": false,
          "hasDefault": false,
          "autoIncrement": false,
          "primaryKey": false,
          "unique": false,
          "maxLength": 64
        },
        "action": {
          "name": "action",
          "type": "varchar",
          "nullable": false,
          "hasDefault": false,
          "autoIncrement": false,
          "primaryKey": false,
          "unique": false,
          "maxLength": 16
        },
        "objectId": {
          "name": "objectId",
          "type": "varchar",
          "nullable": false,
          "hasDefault": false,
          "autoIncrement": false,
          "primaryKey": false,
          "unique": false,
          "maxLength": 128
        },
        "data": {
          "name": "data",
          "type": "json",
          "nullable": true,
          "hasDefault": false,
          "autoIncrement": false,
          "primaryKey": false,
          "unique": false
        },
        "createdAt": {
          "name": "createdAt",
          "type": "datetime",
          "nullable": false,
          "hasDefault": true,
          "autoIncrement": false,
          "primaryKey": false,
          "unique": false,
          "autoNowAdd": true
        }
      },
      "primaryKey": [
        "id"
      ],
      "uniques": [],
      "foreignKeys": []
    }
  }
}

export default migration
