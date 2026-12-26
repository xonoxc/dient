/**
 * Public surface of the config package. Tests and the TUI only ever import
 * `@/config`, never the individual modules, so the internal layout (store vs.
 * migrations) can change without touching callers.
 */
export { ConfigStore, ConfigError } from "@/config/config-store"
export type {
  ActivityEntry,
  ConfigChangeMarker,
  ConfigStoreService,
  CreateDatabaseInput,
  UpdateDatabaseInput,
  CreateConnectionInput,
  UpdateConnectionInput,
  QueryHistoryEntry,
  RecordActivityInput,
  AppSessionRecord,
  PublishAppSessionInput,
  AppCommandStatus,
  AppCommandRecord,
  EnqueueAppCommandInput,
  CompleteAppCommandInput,
} from "@/config/config-store"
