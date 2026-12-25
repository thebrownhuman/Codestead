export function parseLocalDatabaseUrl(value: string | undefined): {
  port: number;
  password: string;
};
