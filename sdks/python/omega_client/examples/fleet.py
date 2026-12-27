from omega_client import FleetError


def ask_agent(fleet, agent, question):
    try:
        return fleet.invoke(agent, question)
    except FleetError as error:
        # On an `omega serve` deployment a wait that ran out has the code network_error.
        if error.code not in ("timeout", "network_error") or error.run_id is None:
            raise
        # The run goes on: wait for it instead of starting it again.
        return fleet.wait_for_run(error.run_id, agent=agent)


def read_answer(fleet, agent, question, show):
    events = fleet.stream(agent, question)
    for event in events:
        if event.type == "message_delta":
            show(event.text or "")
    # The run has the answer and the status it ended with.
    run = fleet.get_run(events.run_id, agent=agent)
    return run.output, run.status
