/** Strips Conform's `type`, an input attribute the Base UI checkbox root does not take. */
export const omitType = <Props extends {type?: unknown}>({
  type: _type,
  ...props
}: Props): Omit<Props, 'type'> => props;
