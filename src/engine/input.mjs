// The input of a workflow, closed. A struct would drop a field it does not know without a word, and the run would go on
// with a default in place of what a misspelt field asked for.
export const closed = (struct) => {
  const names = Object.keys(struct.fields);
  return Schema.StructWithRest(struct, [Schema.Record(Schema.String, Schema.Unknown)]).check(Schema.makeFilter((given) => {
    const unknown = Object.keys(given).filter((key) => !names.includes(key));
    return !unknown.length || `unknown field ${unknown.join(", ")}. The fields are ${names.join(", ")}`;
  }));
};
